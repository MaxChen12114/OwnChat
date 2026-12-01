/**
 * The think toggle as a typed factory: the `#thinkToggle` button, the fixed-position level menu and
 * the tiny bit of state the old wiring kept in its closure (the open menu node).
 *
 * The policy half (levels, capability, payload, labels) stays in `services/ui/think-control.ts` and
 * is called from here; every platform handle arrives through {@link ThinkControlDeps}. The DOM
 * contract is unchanged and narrow on purpose: `#thinkToggle`, an optional `.think-label` inside
 * it, and a `#thinkLevelMenu` appended to `<body>`. `create()` must work with no toggle at all
 * (sandboxed hosts and tests build the instance without one).
 * @module services/ui/think-control/toggle
 */
import {
  THINK_LEVEL_KEY,
  buildThinkCap,
  resolveThinkLevel,
  thinkLevelLabel,
  thinkLevelOrDefault,
  thinkLevelsFor,
  thinkMenuOptions,
  thinkMenuPosition,
  thinkRequestPayload,
  thinkTableFrom,
  thinkToggleView,
} from "../think-control";
import type { ThinkCap, ThinkPayload, ThinkTable, ThinkToggleView } from "../think-control";
import type { ThinkControlDeps, ThinkToggleHost } from "./deps";

/** The toggle button plus the one control member the old code set directly. */
export interface ThinkToggleEl extends HTMLElement {
  disabled?: boolean;
}

/** What `create()` returns; the page keeps it as `thinkControl` and forwards three methods. */
export interface ThinkControlInstance {
  getThinkLevel(): string;
  thinkLevelLabel(v: string): string;
  thinkLevelsFor(model: string, style: string, allowed: string[] | null): string[];
  buildThinkCap(supports: boolean, style: string, model: string, allowed: string[] | null): ThinkCap;
  resolveThinkLevel(cap: ThinkCap): string;
  getActiveThinkCaps(): ThinkCap;
  thinkRequestPayload(): ThinkPayload;
  updateThinkToggleUI(): void;
  openThinkMenu(): void;
  closeThinkMenu(): void;
  bind(): void;
  _thinkToggle: ThinkToggleEl | null;
}

/** A menu row element; the wiring only sets text, style and listeners. */
type MenuItemEl = HTMLElement;

/**
 * Build the toggle instance on top of the deps object.
 * @param deps - platform handles resolved by the adapter.
 * @param host - the page's channel/thinking accessors (the old `h` argument).
 */
export function createThinkToggle(deps: ThinkControlDeps, host?: ThinkToggleHost | null): ThinkControlInstance {
  /** The old closure's `var h = host || {}`; every access keeps the same call site shape. */
  const h = host || null;
  const table: ThinkTable = thinkTableFrom(deps.table());
  const doc = deps.doc;
  const toggleEl: ThinkToggleEl | null = doc ? doc.getElementById("thinkToggle") : null;
  let menuEl: HTMLElement | null = null;

  function getThinkLevel(): string {
    return thinkLevelOrDefault(deps.lsGet(THINK_LEVEL_KEY), table);
  }

  function hostModel(): string {
    return h ? h.getModel() : "";
  }

  function thinkingOn(): boolean {
    return h ? !!h.isThinkingOn() : false;
  }

  function setThinkingOn(on: boolean): void {
    if (h) h.setThinkingOn(on);
  }

  function capsNow(): ThinkCap {
    const channel = deps.channel(h);
    if (!channel) return buildThinkCap(table, true, "deepseek", hostModel(), null);
    return buildThinkCap(table, channel.supports, channel.style, channel.model, channel.allowed);
  }

  function updateThinkToggleUI(): void {
    if (!toggleEl) return;
    const view: ThinkToggleView = thinkToggleView(table, capsNow(), thinkingOn(), getThinkLevel());
    const label = toggleEl.querySelector ? toggleEl.querySelector(".think-label") : null;
    if (label) label.textContent = view.text;
    else toggleEl.textContent = view.text;
    toggleEl.setAttribute("aria-pressed", view.pressed ? "true" : "false");
    if (toggleEl.classList && toggleEl.classList.toggle) toggleEl.classList.toggle("active", view.pressed);
    toggleEl.disabled = view.disabled;
    toggleEl.style.opacity = view.opacity;
    toggleEl.title = view.title;
  }

  function closeThinkMenu(): void {
    if (menuEl && menuEl.parentNode) menuEl.parentNode.removeChild(menuEl);
    menuEl = null;
    doc.removeEventListener("click", onDocClick);
  }

  function onDocClick(e: Event): void {
    const target = e.target instanceof Element ? e.target : null;
    const insideToggle = toggleEl && toggleEl.contains && target ? toggleEl.contains(target) : false;
    if (menuEl && target && !menuEl.contains(target) && target !== toggleEl && !insideToggle) closeThinkMenu();
  }

  function openThinkMenu(): void {
    closeThinkMenu();
    if (!toggleEl) return;
    const cap = capsNow();
    if (!cap.available) return; // Disabled button: offering dead levels would only confuse.
    const isLight = deps.isLightTheme();
    const menu = doc.createElement("div");
    menu.id = "thinkLevelMenu";
    menu.style.cssText = "position:fixed;z-index:9999;min-width:140px;border-radius:10px;padding:4px;box-shadow:0 8px 24px rgba(0,0,0,.35);";
    menu.style.background = isLight ? "#ffffff" : "#1c1c22";
    menu.style.border = "1px solid " + (isLight ? "#ddd" : "#3a3a44");
    menu.style.color = isLight ? "#222" : "#eee";

    const options = thinkMenuOptions(table, cap, thinkingOn(), getThinkLevel());
    options.forEach(function (opt) {
      const it: MenuItemEl = doc.createElement("div");
      it.style.cssText = "padding:7px 10px;border-radius:7px;cursor:pointer;font-size:13px;white-space:nowrap;"
        + (opt.active ? ("background:" + (isLight ? "#eaeaea" : "#33333d") + ";font-weight:600;") : "");
      it.textContent = opt.label;
      it.addEventListener("mouseenter", function () { it.style.background = isLight ? "#f0f0f0" : "#2a2a32"; });
      it.addEventListener("mouseleave", function () {
        it.style.background = opt.active ? (isLight ? "#eaeaea" : "#33333d") : "transparent";
      });
      it.addEventListener("click", function (e) {
        e.stopPropagation();
        if (opt.v === "__off__") {
          if (!cap.offAllowed) return;
          setThinkingOn(false);
          deps.lsSet(h ? h.lsThinkingKey : undefined, "0");
        } else if (opt.v === "__on__") {
          setThinkingOn(true);
          deps.lsSet(h ? h.lsThinkingKey : undefined, "1");
        } else {
          setThinkingOn(true);
          deps.lsSet(h ? h.lsThinkingKey : undefined, "1");
          deps.lsSet(THINK_LEVEL_KEY, opt.v);
        }
        updateThinkToggleUI();
        closeThinkMenu();
      });
      menu.appendChild(it);
    });

    doc.body.appendChild(menu);
    const pos = thinkMenuPosition(
      toggleEl.getBoundingClientRect(),
      { height: menu.offsetHeight, width: menu.offsetWidth },
      deps.innerWidth(),
    );
    menu.style.top = pos.top + "px";
    menu.style.left = pos.left + "px";
    menuEl = menu;
    // The click that opened the menu is still propagating: defer the outside-click listener.
    deps.setTimeout(function () { doc.addEventListener("click", onDocClick); }, 0);
  }

  function bind(): void {
    if (!toggleEl) return;
    toggleEl.addEventListener("click", function (e) {
      e.stopPropagation();
      if (menuEl) { closeThinkMenu(); return; }
      openThinkMenu();
    });
  }

  return {
    getThinkLevel: getThinkLevel,
    thinkLevelLabel: function (v: string) { return thinkLevelLabel(table, v); },
    thinkLevelsFor: function (model: string, style: string, allowed: string[] | null) { return thinkLevelsFor(table, model, style, allowed); },
    buildThinkCap: function (supports: boolean, style: string, model: string, allowed: string[] | null) {
      return buildThinkCap(table, supports, style, model, allowed);
    },
    resolveThinkLevel: function (cap: ThinkCap) { return resolveThinkLevel(getThinkLevel(), cap); },
    getActiveThinkCaps: capsNow,
    thinkRequestPayload: function () {
      return thinkRequestPayload(capsNow(), thinkingOn(), getThinkLevel());
    },
    updateThinkToggleUI: updateThinkToggleUI,
    openThinkMenu: openThinkMenu,
    closeThinkMenu: closeThinkMenu,
    bind: bind,
    _thinkToggle: toggleEl,
  };
}
