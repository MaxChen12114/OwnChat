/**
 * Agent-mode boot wiring: read the persisted flag, capture the rail elements, build the panel, and
 * follow every external change (gear/resize, `storage`, `visibilitychange`, sync status) through the
 * same refresh path.
 *
 * The rules stay in `services/ui/agent-mode-orchestrator.ts` (mode flag, button state, target box,
 * console health, remount condition, external-key filter, startup plan); the panel DOM lives in
 * `panel.ts`. This module only connects them to {@link AgentModeDeps}.
 *
 * One init per page: `safeInit` runs on DOMContentLoaded (or immediately when the document is
 * already parsed) and is repeated once at 400 ms in case the boot list appended this script after
 * the event.
 * @module services/ui/agent-mode-orchestrator/orchestrator
 */
import {
  AM_LS_AGENT,
  amAgentOnValue,
  amButtonState,
  amIsAgentOn,
  amIsExternalSettingsKey,
  amNeedsRemount,
  amStartupPlan,
} from "../agent-mode-orchestrator";
import type { AgentModeDeps } from "./deps";
import { createAgentPanel } from "./panel";

/**
 * Start the orchestrator. DOM lookup, mounting and every subscription happen inside `init()`, so
 * an early call against a still-loading page only registers the boot pass.
 * @param deps - platform handles resolved by the adapter.
 */
export function startAgentModeOrchestrator(deps: AgentModeDeps): void {
  let _agentInited = false;

  function isAgentOn(): boolean {
    return amIsAgentOn(deps.lsGet(AM_LS_AGENT));
  }

  function init(): void {
    const btn = deps.doc.getElementById("agentModeBtn");
    const multiBtn = deps.doc.getElementById("multiAgentToggle");
    const agentConsoleSlot = deps.doc.getElementById("agentConsoleSlot");
    const fishbowlSlot = agentConsoleSlot || deps.doc.getElementById("fishbowlSlot");
    const emptyHint = deps.doc.getElementById("agentEmptyHint") || deps.doc.getElementById("fishbowlEmptyHint");
    const panel = createAgentPanel(deps, {
      fishbowlSlot: fishbowlSlot,
      emptyHint: emptyHint,
      agentConsoleSlot: agentConsoleSlot,
    });

    function updateBtnUI(): void {
      if (!btn) return;
      const st = amButtonState(isAgentOn());
      btn.classList.toggle("active", st.active);
      btn.setAttribute("aria-pressed", st.ariaPressed);
      btn.title = st.title;
    }

    function applyAgentMode(on: boolean): void {
      deps.lsSet(AM_LS_AGENT, amAgentOnValue(on));
      panel.syncClass(on);
      if (on) panel.mount();
      else panel.unmount();
      updateBtnUI();
    }

    if (btn) btn.addEventListener("click", function () { applyAgentMode(!isAgentOn()); });
    let agentResizeT: unknown = 0;
    deps.onResize(function () {
      deps.clearTimeout(agentResizeT);
      agentResizeT = deps.setTimeout(function () {
        try { if (amNeedsRemount(isAgentOn(), panel.healthy())) panel.mount(); } catch (e) { swallow("ui.agent-mode-orchestrator.orchestrator", e); }
      }, 250);
    });

    function refreshModeButtons(): void {
      try { panel.syncClass(isAgentOn()); } catch (e) { swallow("ui.agent-mode-orchestrator.orchestrator", e); }
      try { updateBtnUI(); } catch (e) { swallow("ui.agent-mode-orchestrator.orchestrator", e); }
      try { deps.dispatch("multi-agent:changed"); } catch (e) { swallow("ui.agent-mode-orchestrator.orchestrator", e); }
    }
    function applyExternalSettings(): void {
      refreshModeButtons();
      try { deps.applyThemeFromLS(); } catch (e) { swallow("ui.agent-mode-orchestrator.orchestrator", e); }
      try { deps.dispatch("cfw:external-settings"); } catch (e) { swallow("ui.agent-mode-orchestrator.orchestrator", e); }
    }
    try {
      deps.onStorage(function (e) {
        if (!e) return;
        const key = typeof e === "object" ? Reflect.get(e, "key") : null;
        if (amIsExternalSettingsKey(key)) applyExternalSettings();
      });
      deps.onVisibilityChange(function () { if (!deps.isHidden()) applyExternalSettings(); });
      (function wireSyncModeRefresh() {
        let tries = 0;
        (function go() {
          if (deps.syncOnStatus(applyExternalSettings)) return;
          if (tries++ < 40) deps.setTimeout(go, 500);
        })();
      })();
    } catch (e) { swallow("ui.agent-mode-orchestrator.orchestrator", e); }

    if (multiBtn) {
      multiBtn.addEventListener("click", function () {
        deps.setTimeout(function () {
          updateBtnUI();
          deps.dispatch("multi-agent:changed");
        }, 80);
      });
    }
    updateBtnUI();
    // The two mode cards are independent switches: a session restored with both flags on stays
    // that way (the two features are designed to run together). No startup convergence.
    const startup = amStartupPlan(isAgentOn());
    if (startup.syncClass) panel.syncClass(true);
    if (startup.delayedMount) deps.setTimeout(function () { panel.mount(); }, 600);
  }

  function safeInit(){ if (_agentInited) return; _agentInited = true; init(); }
  if (deps.doc.readyState === "loading") deps.doc.addEventListener("DOMContentLoaded", safeInit);
  else safeInit();
  deps.setTimeout(safeInit, 400);
}
