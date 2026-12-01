/**
 * The card's three buttons: export to the clipboard, clear the log, and the manual cloud-sync pull.
 *
 * Each handler is bound only when its button exists — the card shell is shared with older pages
 * that may not carry all three. Cloud sync is optional: without the facade or a password-backed
 * token the button explains what is missing instead of failing silently, and the label doubles as
 * the progress indicator.
 *
 * @module services/ui/cost-log/actions
 */
import { costLogJson } from "../cost-log";
import type { CostLogCard } from "./card";
import type { CostLogDeps } from "./deps";

/** The storage key the clear button removes; the same one the ledger writes. */
const LS_COST_LOG = "cfw_cost_log_v1";

/** Bind the export button (clipboard with a prompt fallback). */
export function wireCostExport(deps: CostLogDeps): void {
  const btn = deps.byId("costExportBtn");
  if (!btn) return;
  deps.onEl(btn, "click", function () {
    const json = costLogJson(deps.loadLog());
    const written = deps.clipboardWrite(json);
    if (written) {
      written.then(
        function () {
          deps.alert("已导出到剪贴板");
        },
        function () {
          deps.prompt("复制下方 JSON：", json);
        },
      );
    } else {
      deps.prompt("复制下方 JSON：", json);
    }
  });
}

/** Bind the clear button (confirm, remove the key, repaint, refresh the top bar). */
export function wireCostClear(deps: CostLogDeps, card: CostLogCard): void {
  const btn = deps.byId("costClearBtn");
  if (!btn) return;
  deps.onEl(btn, "click", function () {
    if (!deps.confirm("确定清空所有费用日志？此操作不可恢复。\n建议先导出备份。")) return;
    deps.storageRemove(LS_COST_LOG);
    card.render();
    deps.refreshTopbar();
  });
}

/**
 * Bind the manual-sync button. The label doubles as the progress indicator: "同步中…" while the
 * push/pull runs, "✓ 已同步" for 1.8s, then the original label comes back.
 */
export function wireCostSync(deps: CostLogDeps, card: CostLogCard): void {
  const btn = deps.byId("costSyncNowBtn");
  if (!btn) return;
  deps.onEl(btn, "click", async function () {
    const sync = deps.syncFacade();
    if (!sync || !sync.pushCostNow) {
      deps.alert("云同步模块未就绪");
      return;
    }
    const status = (sync.getStatus && sync.getStatus()) || {};
    if (!status.hasToken) {
      deps.alert("请先在设置里启用云同步（需密码）后再同步费用");
      return;
    }
    const label = btn.textContent;
    btn.disabled = true;
    btn.textContent = "同步中…";
    try {
      await sync.pushCostNow();
      if (sync.pullCostOnStartup) await sync.pullCostOnStartup();
      card.render();
      deps.refreshTopbar();
      btn.textContent = "✓ 已同步";
      deps.setTimer(function () {
        btn.textContent = label;
        btn.disabled = false;
      }, 1800);
    } catch (err) {
      btn.textContent = label;
      btn.disabled = false;
      deps.alert("费用同步失败：" + ((err && err.message) || err));
    }
  });
}
