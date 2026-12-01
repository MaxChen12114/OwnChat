/**
 * The remote-PC settings card as a typed factory: placement, skeleton, the checkbox plans'
 * persistence, the health/status refresh, the panic exit and the desktop-only bridge-token row.
 *
 * Every decision (where the card belongs, what the health line says, what a toggle stores) stays in
 * `services/local/pc-settings-card.ts`; this module executes them against {@link PcSettingsDeps}.
 * The eight localStorage keys arrive from the adapter so the classic file remains their single
 * textual home.
 *
 * Mount is idempotent by construction: `pcMountTarget` answers `skip` when the card already sits in
 * the agent category, and the caller must not remove it first — rebuilding would drop the status
 * line on every gear click.
 * @module services/local/pc-settings-card/card
 */
import {
  pcApiErrorText,
  pcApiRequest,
  pcBridgePlan,
  pcCardHtml,
  pcDeskUrl,
  pcDeskVisible,
  pcEnablePlan,
  pcHealthBits,
  pcMountTarget,
  pcSkipPlan,
  pcStatusColor,
  pcStatusFailure,
  pcToken,
} from "../pc-settings-card";
import type { PcApiOptions, PcStatusLine } from "../pc-settings-card";
import type { PcSettingsDeps, PcStorageKeys } from "./deps";

/**
 * Build and start the card. The boot pass waits 900 ms: the settings tree is rendered by scripts
 * that run after this one, and an immediate mount would find no `#settings`.
 * @param deps - platform handles resolved by the adapter.
 * @param keys - the eight storage keys the adapter owns.
 */
export function startPcSettingsCard(deps: PcSettingsDeps, keys: PcStorageKeys): void {
  function ls(key: string): string | null {
    return deps.lsGet(key);
  }
  function lsSet(key: string, value: string): void {
    deps.lsSet(key, value);
  }
  function lsDel(key: string): void {
    deps.lsDel(key);
  }

  function toast(msg: string): void {
    if (deps.feedbackToast(msg)) return;
    const el = deps.byId("pcRemoteStatus");
    if (el) el.textContent = msg;
  }

  function setStatus(line: PcStatusLine): void {
    const el = deps.byId("pcRemoteStatus");
    if (!el) return;
    el.textContent = line.text;
    el.style.color = pcStatusColor(line.tone);
  }

  function api(op: string, opts?: PcApiOptions): Promise<unknown> {
    const req = pcApiRequest(op, opts || {}, pcToken(ls(keys.token), ls(keys.auth)));
    return deps.fetch(req.url, req.init).then(function (r) {
      return r.json().catch(function () { return null; }).then(function (d) {
        if (!r.ok) throw new Error(pcApiErrorText(r.status, d));
        return d;
      });
    });
  }

  async function refresh(): Promise<void> {
    if (ls(keys.unlocked) !== "1") return;
    setStatus({ text: "读取状态…", tone: "" });
    try {
      const h = await api("/health");
      let s: unknown = null;
      try { s = await api("/status"); } catch (e) { swallow("local.pc-settings-card.card", e); }
      const bits = pcHealthBits(h, s);
      if (bits === null) throw new Error("健康接口返回非对象");
      setStatus({ text: bits, tone: "good" });
    } catch (e) {
      setStatus(pcStatusFailure(e));
    }
  }

  function mount(): void {
    if (ls(keys.unlocked) !== "1") return;
    const settings = deps.byId("settings");
    if (!settings) return;
    const agentCat = settings.querySelector('.set-cat[data-cat="agent"]');
    let existing = deps.byId("pcRemoteCard");
    const footer = deps.byId("settingsFooter");
    const target = pcMountTarget({
      hasAgentCat: !!agentCat,
      cardInAgentCat: !!(existing && agentCat && existing.parentNode === agentCat),
      footerInSettings: !!(footer && footer.parentNode === settings),
    });
    if (target === "skip") return;
    if (existing) existing.remove();

    const card = deps.doc.createElement("div");
    card.className = "card";
    card.id = "pcRemoteCard";
    card.innerHTML = pcCardHtml(deps.isTauri(), deps.bridgeHost());
    if (target === "agent") agentCat.appendChild(card);
    else if (target === "footer") settings.insertBefore(card, footer);
    else settings.appendChild(card);

    const cb = card.querySelector<HTMLInputElement>("#pcRemoteEnable");
    cb.checked = ls(keys.enabled) === "1";
    cb.addEventListener("change", function () {
      const plan = pcEnablePlan(cb.checked);
      lsSet(keys.enabled, plan.value);
      setStatus(plan.status);
      const pcTools = deps.pcTools();
      if (pcTools && typeof pcTools.setEnabled === "function") pcTools.setEnabled(cb.checked);
    });

    const skipCb = card.querySelector<HTMLInputElement>("#pcSkipConfirm");
    skipCb.checked = ls(keys.skip) === "1";
    skipCb.addEventListener("change", function () {
      const plan = pcSkipPlan(skipCb.checked);
      lsSet(keys.skip, plan.value);
      setStatus(plan.status);
    });

    card.querySelector("#pcRemoteRefresh").addEventListener("click", refresh);

    let deskBtn = card.querySelector<HTMLButtonElement>("#pcRemoteDesk");
    if (!pcDeskVisible(ls(keys.deskOn)) && deskBtn) { deskBtn.remove(); deskBtn = null; }
    if (deskBtn) deskBtn.addEventListener("click", function () {
      try { deps.open(pcDeskUrl(ls(keys.desk)), "_blank", "noopener"); } catch (e) { toast("打开失败：" + e.message); }
    });

    card.querySelector("#pcRemotePanic").addEventListener("click", async function () {
      try {
        await api("/panic", { body: {} });
        setStatus({ text: "已急停：输入通道关闭，重启 pc-bridge 才恢复。", tone: "bad" });
      } catch (e) { setStatus({ text: "急停失败：" + ((e && e.message) || e), tone: "bad" }); }
    });

    // Desktop-only row; the shell probe decides whether the node exists at all.
    const btIn = card.querySelector<HTMLInputElement>("#pcBridgeTokenInput");
    if (btIn) {
      const btSave = card.querySelector<HTMLButtonElement>("#pcBridgeTokenSave");
      btIn.value = ls(keys.bridge) || "";
      btSave.addEventListener("click", function () {
        const plan = pcBridgePlan(btIn.value);
        if (plan.remove) lsDel(keys.bridge);
        else lsSet(keys.bridge, plan.value);
        setStatus(plan.status);
      });
    }

    refresh();
  }

  // The panel may be opened long after boot; the gear click buys one more mount pass.
  function wire(): void {
    const btn = deps.byId("settingsBtn");
    if (btn && !btn.dataset.pcWired) {
      btn.dataset.pcWired = "1";
      btn.addEventListener("click", function () { deps.setTimeout(mount, 250); });
    }
    mount();
  }

  if (deps.doc.readyState === "loading") {
    deps.doc.addEventListener("DOMContentLoaded", function () { deps.setTimeout(wire, 900); });
  } else {
    deps.setTimeout(wire, 900);
  }
}
