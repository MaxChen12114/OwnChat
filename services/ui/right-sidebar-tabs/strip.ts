/**
 * The right-sidebar strip as a typed factory: the tab scan, the delegated click, the three automatic
 * switches (boot pass, console mount, topbar button) and the `hidden`/aria painting.
 *
 * The selection rules stay in `services/ui/right-sidebar-tabs.ts` (`rsTabPlan` / `rsBootTab` /
 * `rsSlotChange` / `rsToggleTarget`); this module executes them against {@link RightSidebarTabsDeps}.
 * No global is published: the strip's contract is the DOM.
 *
 * Two invariants the old wiring paid for and this keeps:
 *  - `readTabs()` re-queries `.rs-tab` on every use. panel-host renders the buttons at runtime, so a
 *    parse-time snapshot is always empty and silently kills all three switches.
 *  - one delegated listener on `#rightSidebar` survives re-renders; per-button binding loses the
 *    buttons panel-host creates after this script parses.
 * @module services/ui/right-sidebar-tabs/strip
 */
import { RS_CHAT_TAB, RS_INITIAL_TAB, rsBootTab, rsSlotChange, rsTabPlan, rsToggleTarget } from "../right-sidebar-tabs";
import type { RightSidebarTabsDeps } from "./deps";

/** A `closest`-speaking handle; the vm harnesses pass plain objects, not real Elements. */
interface ClosestHandle {
  closest(selector: string): Element | null;
}

/**
 * Narrow an event target to a `closest` handle without naming the DOM constructors.
 * `instanceof Element` would break the vm harnesses, which run without a DOM class table.
 */
function asClosest(target: unknown): ClosestHandle | null {
  if (!target || typeof target !== "object") return null;
  const closest = Reflect.get(target, "closest");
  if (typeof closest !== "function") return null;
  return {
    closest(selector: string) {
      return closest.call(target, selector);
    },
  };
}

/** Read `data-rs-tab` for every button, in DOM order — the engine's tab-name list. */
function namesOf(tabs: ArrayLike<Element>): string[] {
  const out: string[] = [];
  for (let i = 0; i < tabs.length; i++) out.push(tabs[i].getAttribute("data-rs-tab"));
  return out;
}

/**
 * Mount the strip. Bails when `#rightSidebar` is absent, exactly like the old script did.
 * @param deps - platform handles resolved by the adapter.
 */
export function mountRightSidebarTabs(deps: RightSidebarTabsDeps): void {
  const rs = deps.doc.getElementById("rightSidebar");
  if (!rs) return;
  const panels = rs.querySelectorAll(".rs-panel");
  const slot = deps.byId("fishbowlSlot");
  // This used to be an accidental global (assignment without var) pointing at the agent console
  // slot; nothing ever read it off `window`, so it stays local now.
  const consoleSlot = deps.byId("agentConsoleSlot");

  const panelNames: string[] = [];
  for (let j = 0; j < panels.length; j++) panelNames.push(panels[j].getAttribute("data-rs-panel"));

  /** Current buttons, in DOM order. Never cache the result: panel-host owns the markup. */
  function readTabs(): NodeListOf<Element> { return rs.querySelectorAll(".rs-tab"); }

  /** `data-rs-tab` of the current buttons, in DOM order — the engine's tab-name list. */
  function readTabNames(): string[] {
    return namesOf(readTabs());
  }

  /**
   * Moves the selection.
   *
   * panel-host owns the fixed-tab state machine (persisted tab, which panel is visible, the tab
   * highlight), so when it is mounted the move is handed to `panelSvc.chooseTab` — painting our own
   * copy of the classes left the highlight and the visible panel disagreeing after the next
   * apply(). The local plan below is the fallback for a page without panel-host.
   *
   * @returns false when the strip has no buttons yet (panel-host has not rendered) — the initial
   * state then belongs to panel-host's apply(), which restores the persisted tab.
   */
  function activate(name: string | null): boolean {
    const tabs = readTabs();
    if (!tabs.length) return false;
    if (deps.panelChoice(name)) return true;
    const view = rsTabPlan(readTabNames(), panelNames, name);
    for (let t = 0; t < tabs.length; t++) {
      const tabView = view.tabs[t];
      tabs[t].classList.toggle("active", tabView.active);
      tabs[t].setAttribute("aria-selected", tabView.ariaSelected);
      if (tabView.clearActivity) tabs[t].classList.remove("has-activity");
    }
    for (let p = 0; p < panels.length; p++) {
      const panelView = view.panels[p];
      panels[p].classList.toggle("active", panelView.active);
      if (panelView.hidden) panels[p].setAttribute("hidden", "");
      else panels[p].removeAttribute("hidden");
    }
    return true;
  }

  // One listener for the whole strip. Per-button listeners would bind to nodes that panel-host
  // re-renders (and drop the ones it creates after this file parses).
  rs.addEventListener("click", function (e) {
    const node = asClosest(e.target);
    const tab = node ? node.closest(".rs-tab") : null;
    if (!tab) return;
    activate(tab.getAttribute("data-rs-tab"));
  });

  /**
   * Runs `fn` once the strip has buttons. The boot pass below can fire before panel-host rendered
   * them (this script's timer starts at parse time, the render happens at DOMContentLoaded), and a
   * silently dropped switch is exactly what this file used to do with its parse-time snapshot.
   * `fn` runs immediately when the buttons are already there.
   */
  function whenStripReady(fn: () => void): void {
    if (readTabs().length) { fn(); return; }
    const box = deps.byId("rsTabs");
    if (!box) return;
    const mo = deps.observe(box, function () {
      if (!readTabs().length) return;
      if (mo) mo.disconnect();
      fn();
    });
  }

  // Since 2026-11-09 the activity column holds only the agent timeline, which is empty until an
  // agent has run: landing there on load showed a blank right sidebar whenever a group chat existed.
  // The decision is taken at 900 ms (slot child counts are settled by then); the *move* waits for
  // the strip, which may still be unrendered on a cold load.
  deps.setTimeout(function () {
    const target = rsBootTab(
      consoleSlot ? consoleSlot.childElementCount : null,
      slot ? slot.childElementCount : null,
    );
    if (target) whenStripReady(function () { activate(target); });
  }, 900);

  // The console mounting into its slot switches the strip to its own tab, or it stays hidden behind
  // the image panel. A re-render while already selected only lights the unread dot.
  if (slot) {
    let wasFilled = slot.childElementCount > 0;
    deps.observe(slot, function () {
      const nowFilled = slot.childElementCount > 0;
      const action = rsSlotChange(wasFilled, nowFilled);
      if (action === "activate-chat") {
        activate(RS_CHAT_TAB);
      } else if (action === "mark-activity") {
        const chatTab = rs.querySelector('.rs-tab[data-rs-tab="chat"]');
        if (chatTab && !chatTab.classList.contains("active")) chatTab.classList.add("has-activity");
      }
      wasFilled = nowFilled;
    });
  }

  const multiAgentBtn = deps.byId("multiAgentToggle");
  if (multiAgentBtn) {
    multiAgentBtn.addEventListener("click", function () {
      deps.setTimeout(function () {
        const target = rsToggleTarget(slot ? slot.childElementCount > 0 : false);
        if (target) activate(target);
      }, 80);
    });
  }

  // Force the historical first tab only when a strip already exists. With the runtime-rendered strip
  // this is a no-op by construction: panel-host's apply() has already restored `st.tab` (including a
  // persisted "status"), and overriding that here is the "I clicked activity once and now every open
  // starts on activity" class of bug.
  if (readTabs().length) activate(RS_INITIAL_TAB);
}
