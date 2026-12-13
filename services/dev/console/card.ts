/**
 * The self-mounted developer settings cards: 开发者工具, 一键导出 and I/O 记录落盘.
 *
 * Why self-mounted: index.html keeps only an empty `setDevSlot` div inside the dev category, and a
 * page that has not caught up with the slot contract must keep working — a missing slot or an
 * already-mounted card is skipped silently. The three cards are one factory because they share the
 * slot claim and the button bindings that follow it.
 * @module services/dev/console/card
 */
import type { DevDeps } from "./deps";
import type { DevIo } from "./io";
import type { DevLate } from "./state";
import type { DevHandle } from "./handle";
import { IO_RECORD_KEY } from "../console";

/** The one entry the boot sequence calls. */
export interface DevCard {
  mountCard(): void;
}

/**
 * Build the card mounter.
 * @param deps - platform ports (the slot registry, the DOM).
 * @param handle - the mode handle (the disable button restarts into production).
 * @param io - the 落盘 switch state.
 * @param late - the panel/HUD openers, the exporters and the toast.
 * @returns The mounter.
 */
export function createDevCard(deps: DevDeps, handle: DevHandle, io: DevIo, late: DevLate): DevCard {
  function mountCard(): void {
    const slots = deps.services.slots;
    const slot = deps.dom.of(slots ? slots.pick("setDevSlot") : null);
    if (slot && slots) slots.claim({ cardId: "devToolsCard", slotId: "setDevSlot" });
    if (!slot || deps.dom.byId("devToolsCard")) return;
    const c1 = deps.dom.make("div");
    c1.className = "card";
    c1.id = "devToolsCard";
    c1.setAttribute("data-dev-only", "");
    c1.innerHTML = '<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M14.7 6.3a4 4 0 0 0-5.4 5.4L3 18v3h3l6.3-6.3a4 4 0 0 0 5.4-5.4l-2.4 2.4-2-2z"/></svg>开发者工具</h4>'
      + '<p>打开调试面板——请求 I/O 探查、故障注入、参数覆盖、prompt 透视、清洗管线追踪。顶栏 Dev 按钮<b>长按 1.5 秒</b>可关闭开发者模式。</p>'
      + '<div class="rowline"><div class="btn-row">'
      + '<button class="smallbtn" id="devOpenPanelBtn">打开 Dev Panel</button>'
      + '<button class="smallbtn" id="devHudOnBtn">显示 HUD</button>'
      + '<button class="smallbtn danger" id="devDisableBtn">关闭开发者模式</button>'
      + "</div></div>"
      + '<div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>长按 GitHub 按钮 1.2s 可切换开发者模式（无需打开设置）。</span></div>';
    slot.appendChild(c1);
    const c2 = deps.dom.make("div");
    c2.className = "card";
    c2.id = "devExportCard";
    c2.setAttribute("data-dev-only", "");
    c2.innerHTML = '<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 15V5"/><path d="M8 11l4 4 4-4"/><path d="M5 18v1.5A1.5 1.5 0 0 0 6.5 21h11a1.5 1.5 0 0 0 1.5-1.5V18"/></svg>一键导出</h4>'
      + "<p>把本地数据复制到剪贴板或下载为文件，方便迁移 / 调试 / 备份。</p>"
      + '<div class="rowline"><div class="btn-row">'
      + '<button class="smallbtn" id="exportCfwLsBtn">复制 cfw_* LS</button>'
      + '<button class="smallbtn" id="exportAllLsBtn">复制全部 LS</button>'
      + '<button class="smallbtn" id="exportRecordsBtn">下载 I/O 记录</button>'
      + "</div></div>";
    slot.appendChild(c2);
    const c3 = deps.dom.make("div");
    c3.className = "card";
    c3.id = "devIoCard";
    c3.setAttribute("data-dev-only", "");
    c3.innerHTML = '<h4><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M4 6h16v12H4z"/><path d="M8 10h8"/><path d="M8 14h5"/></svg>I/O 记录落盘</h4>'
      + "<p>把每次 /api/chat 的完整记录（出站 payload + 入站原始流 + 服务端装配回显）写进本机 IndexedDB，<b>刷新页面后打开 Dev Panel 仍在</b>（列表里标 ⟲）。</p>"
      + '<div class="rowline"><div class="btn-row">'
      + '<label class="smallbtn" style="display:inline-flex;align-items:center;gap:7px;cursor:pointer;"><input type="checkbox" id="devIoRecChk" style="accent-color:var(--btn-bg,#9aa3ff);">开启自动落盘</label>'
      + "</div></div>"
      + '<div class="settings-tip"><svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="9"/><path d="M12 11v5"/><path d="M12 7.6h.01"/></svg><span>本机保留最近 50 条、单条响应侧封顶 400KB（超了先丢入站原始流、再截正文并标「已截断」）。<b>不进云同步</b>——这是本机调试数据，同步上去只会占 KV 配额。</span></div>';
    slot.appendChild(c3);
    const op = deps.dom.byId("devOpenPanelBtn");
    if (op) op.addEventListener("click", function () { if (late.openPanel) late.openPanel(); });
    const hudBtn = deps.dom.byId("devHudOnBtn");
    if (hudBtn) hudBtn.addEventListener("click", function () { if (late.showHud) late.showHud(); });
    const dis = deps.dom.byId("devDisableBtn");
    if (dis) dis.addEventListener("click", function () { if (deps.win.confirm("关闭开发者模式并刷新?")) handle.disable(); });
    const ex1 = deps.dom.byId("exportCfwLsBtn");
    if (ex1) ex1.addEventListener("click", function () { const o = late.exportCfwLs ? late.exportCfwLs() : {}; if (late.toast) late.toast("已复制 cfw_* · " + Object.keys(o).length + " 项", 1200); });
    const ex2 = deps.dom.byId("exportAllLsBtn");
    if (ex2) ex2.addEventListener("click", function () { const o = late.exportAllLs ? late.exportAllLs() : {}; if (late.toast) late.toast("已复制全部 · " + Object.keys(o).length + " 项", 1200); });
    const ex3 = deps.dom.byId("exportRecordsBtn");
    if (ex3) ex3.addEventListener("click", function () { if (late.exportAllRecords) late.exportAllRecords(); });
    const iorec = deps.dom.input("devIoRecChk");
    if (iorec) {
      iorec.checked = io.recordOn();
      iorec.addEventListener("change", function () {
        try {
          deps.storage.set(IO_RECORD_KEY, iorec.checked ? "1" : "0");
        } catch (e) {
          /* a quota-full storage only loses the flag */
        }
        if (late.toast) late.toast(iorec.checked ? "I/O 记录会落盘（刷新后仍在）" : "I/O 记录只留在内存", 1600);
      });
    }
  }

  return { mountCard: mountCard };
}
