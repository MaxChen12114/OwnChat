/**
 * The agent console panel on the right rail: the health predicate, the mount (wrapper + peers slot),
 * the unmount restore and the `agent-mode` html class.
 *
 * The decisions stay in `services/ui/agent-mode-orchestrator.ts` (`amTargetBox` /
 * `amConsoleHealthy`); this module executes them against {@link AgentModeDeps} and the slots the
 * orchestrator captured at init.
 *
 * Invariants: the console root must be connected and in the slot the shell moves into its console;
 * a restored session mounts lazily. There is no separate mobile panel any more.
 * @module services/ui/agent-mode-orchestrator/panel
 */
import { amConsoleHealthy, amTargetBox } from "../agent-mode-orchestrator";
import type { AgentModeDeps } from "./deps";

import type { DomApi } from "../../../lib/dom";

/** The emit bridge for lib/dom.ts (`globalThis.domSvc`, published by /shared/lib/dom.js). */
declare const domSvc: DomApi;

/** The elements the orchestrator looked up once; the panel only reads them. */
export interface AgentPanelSlots {
  fishbowlSlot: HTMLElement | null;
  emptyHint: HTMLElement | null;
  agentConsoleSlot: HTMLElement | null;
}

/** The panel operations the orchestrator drives. */
export interface AgentPanel {
  /** Whether an existing console root can be reused. */
  healthy(): boolean;
  mount(): void;
  unmount(): void;
  /** Toggle the html-level `agent-mode` class (swallowed, like the old try/catch). */
  syncClass(on: boolean): void;
}

/** `box.contains(root)` through duck typing: both sides arrive as unknowns from the platform. */
function boxContains(box: unknown, root: unknown): boolean {
  if (!box || typeof box !== "object") return false;
  const contains = Reflect.get(box, "contains");
  return typeof contains === "function" ? !!contains.call(box, root) : false;
}

/**
 * Build the panel operations for one page.
 * @param deps - platform handles resolved by the adapter.
 * @param slots - the rail elements captured by the orchestrator.
 */
export function createAgentPanel(deps: AgentModeDeps, slots: AgentPanelSlots): AgentPanel {
  function healthy(): boolean {
    const connected = deps.consoleConnected();
    const box = amTargetBox(slots.agentConsoleSlot, slots.fishbowlSlot);
    const inside = connected && boxContains(box, deps.consoleRoot());
    return amConsoleHealthy(connected, inside);
  }

  function mount(): void {
    if (healthy()) return;
    deps.setConsoleSvc(null);
    if (!slots.fishbowlSlot) return;
    if (slots.emptyHint) slots.emptyHint.style.display = "none";
    const wrapper = deps.doc.createElement("div");
    wrapper.id = "__agentConsoleRoot";
    wrapper.style.cssText = "display:flex;flex-direction:column;flex:1 1 auto;min-height:0;";
    domSvc.clear(slots.fishbowlSlot);
    slots.fishbowlSlot.removeAttribute("style");
    slots.fishbowlSlot.className = "sidebar-slot";
    const peers = deps.doc.createElement("div");
    peers.id = "__agentPeers";
    peers.style.cssText = "flex:none;";
    slots.fishbowlSlot.appendChild(peers);
    slots.fishbowlSlot.appendChild(wrapper);
    const mounted = deps.mountConsole(wrapper, { autoApprove: false });
    if (mounted.called) {
      deps.setConsoleSvc(mounted.result);
    } else {
      const fallback = domSvc.htmlRaw('<div style="padding:16px;font-size:12px;color:#888;line-height:1.7;display:flex;align-items:flex-start;gap:8px;"><svg width="14" height="14" viewBox="0 0 14 14" fill="none" stroke="currentColor" stroke-width="1.5" style="flex:none;margin-top:1px"><rect x="1" y="5" width="12" height="8" rx="1.5"/><path d="M4 5V3a3 3 0 0 1 6 0v2"/><circle cx="7" cy="9" r="1"/></svg><span id="__agentLoadingText"></span></div>');
      // The skeleton stays a static literal; the copy lands through the text sink.
      const loadingText = fallback.querySelector("#__agentLoadingText");
      if (loadingText) loadingText.textContent = deps.t("agentMode.loading");
      domSvc.setHtml(wrapper, fallback);
    }
    try { deps.dispatch("multi-agent:changed"); } catch (e) { swallow("ui.agent-mode-orchestrator.panel", e); }
  }

  function unmount(): void {
    if (slots.emptyHint) slots.emptyHint.style.display = "";
    if (slots.fishbowlSlot) {
      domSvc.clear(slots.fishbowlSlot);
      slots.fishbowlSlot.removeAttribute("style");
      slots.fishbowlSlot.className = "sidebar-slot";
      slots.fishbowlSlot.style.display = "flex";
      slots.fishbowlSlot.style.flexDirection = "column";
      slots.fishbowlSlot.style.overflowY = "auto";
    }
    deps.setConsoleSvc(null);
    try { deps.dispatch("multi-agent:changed"); } catch (e) { swallow("ui.agent-mode-orchestrator.panel", e); }
  }

  function syncClass(on: boolean): void {
    try { deps.doc.documentElement.classList.toggle("agent-mode", !!on); } catch (e) { swallow("ui.agent-mode-orchestrator.panel", e); }
  }

  return { healthy: healthy, mount: mount, unmount: unmount, syncClass: syncClass };
}
