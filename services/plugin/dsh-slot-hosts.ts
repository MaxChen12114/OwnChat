// services/plugin/dsh-slot-hosts.ts — where a DSH plugin's registered components actually go.
//
// THE PROBLEM THIS SOLVES
//
// A DSH plugin registers into slot NAMES (`shell.overlay`, `settings.section`,
// `sidebar.right.pane.tab`). Those names are DSH's page layout, not ours: our page has a right
// sidebar with its own tab system, a settings panel with its own categories, and no full-page
// overlay host at all. Without a mapping, a plugin mounts successfully and renders into nothing —
// which is the "it works but I see no pet" failure.
//
// THE MAPPING IS DELIBERATELY EXPLICIT, NOT CLEVER
//
// Every DSH slot name is listed with the DOM anchor it renders into and a human note. An unmapped
// name is REPORTED, not silently dropped: a plugin asking for `sidebar.left.pane.tab` gets a warning
// that names the slot, so the next person knows exactly what to add. Guessing (e.g. "anything with
// 'sidebar' goes in the left bar") would put a pet in the file tree.
//
// RENDERING IS A CALLBACK, NOT A FRAMEWORK
//
// This module does not know React. It walks the slot registry, asks the host to create a container,
// and hands the component back through `render(component, container)`. That keeps the React
// dependency in one place (services/plugin/dsh-client-mount.ts / the page wiring) and lets this
// mapping be tested with plain objects.
//
// @module services/plugin/dsh-slot-hosts

import type { ClientSlots, SlotEntry } from "./dsh-client-host.ts";

/** The DOM surface a slot host needs. Attached to the real page in the wiring, faked in tests. */
export interface SlotHostDom {
  /** Find an anchor element by selector, or null when this page does not have it. */
  query(selector: string): SlotHostDomNode | null;
  /** Create an element (a wrapper for one mounted component). */
  create(tag: string): SlotHostDomNode;
}

/** The handful of node operations the mounter uses. */
export interface SlotHostDomNode {
  readonly element: unknown;
  appendChild(child: SlotHostDomNode): void;
  remove(): void;
  setAttribute(name: string, value: string): void;
  addClass(name: string): void;
}

/** One DSH slot name → where it renders. */
export interface SlotHostSpec {
  /** The DSH slot name a plugin registers into. */
  readonly slot: string;
  /** Selector of the container. Null = the page has no such place, so the mapping reports a gap. */
  readonly anchor: string | null;
  /** Wrapper class, so a plugin's block is distinguishable in devtools and in CSS. */
  readonly className: string;
  /** Human explanation. Every entry needs one: this table IS the compatibility record. */
  readonly note: string;
}

/**
 * The mapping. Every entry here was read off a REAL package, not invented:
 *
 *   dsh-pet 0.4.11            shell.overlay, settings.section, sidebar.right.pane.tab
 *   dsh-mobile-plugin 0.5.163 settings.section, sidebar.footer.action, main, diagnosis.txt
 *   dsh-connect-workbuddy 5.38.1  settings.section(.icon), main, sidebar.panellist, sidebar.settings,
 *                                 conversation.composer.dock, conversation.input.right,
 *                                 conversation.input.model.label, shell.quota-notice
 *   dsh-perm-gate 5.10.4      conversation.input.dock, conversation.view, plugins.bundle.config
 *
 * `anchor: null` is a DECISION, not an omission: our page has no input box dock, no whole-conversation
 * view, no bundle-config surface. Those are reported as gaps so the user learns the plugin's control
 * panel is not shown here, instead of the component landing somewhere plausible and wrong.
 *
 * `shell.overlay` is a full-page layer: it appends to `body` so an absolutely-positioned pet is not
 * clipped by any panel's overflow. That is the one position where "append to body" is correct rather
 * than lazy — a pet inside `#app` would scroll with the message list.
 */
export const SLOT_HOST_SPECS: readonly SlotHostSpec[] = [
  {
    slot: "shell.overlay",
    anchor: "body",
    className: "dsh-slot-overlay",
    note: "页面级浮层：桌宠要浮在所有面板之上，且不能被任何容器的 overflow 裁掉。挂 body 是唯一正确位置。",
  },
  {
    slot: "settings.section",
    anchor: "#settings .scn-body, #settings .settings-body, #settings",
    className: "dsh-slot-settings",
    note: "设置页分区：插件的配置卡作为一块内容追加在设置主体里。选择器按优先级从精确到兜底。",
  },
  {
    // A plugin's card may register an icon INTO its own section header. We render it inside the same
    // block rather than inventing a header slot: the component is a glyph, and showing it above the
    // card is the readable equivalent of DSH's inline header icon.
    slot: "settings.section.icon",
    anchor: "#settings .scn-body, #settings .settings-body, #settings",
    className: "dsh-slot-settings-icon",
    note: "设置分区标题旁的小图标：我们把它渲染在同一个设置块内，作为块首的图标行。",
  },
  {
    slot: "sidebar.right.pane.tab",
    // NOT `#rsTabs`: panel-host 的 renderFixedTabs() 对它执行 setHtml(box, frag)，整块内容被替换，
    // 所以任何在此之前 append 的插件节点都会被冲掉（services/panel/host/fixed-tabs.ts:53）。
    // `.rs-body` 是那个 tab 条的同级容器（index.html:378），panel-host 只往里插自己的
    // `<section data-rs-panel>`，从不清空父级 —— 插件的面板块挂在那里，与固定视图并列显示。
    anchor: "#rightSidebar .rs-body, .rs-body",
    className: "dsh-slot-rspanel",
    note: "右侧栏面板区：panel-host 用 setHtml 重建 tab 条，所以插件块不能挂在 tab 条里；挂到 rs-body 这个不被清空的容器，作为并列的一块面板。",
  },
  {
    slot: "sidebar.panellist",
    anchor: "#rightSidebar .rs-body, .rs-body",
    className: "dsh-slot-rspanel",
    note: "右侧栏面板列表项：与 sidebar.right.pane.tab 是同一块区域的两代名字（老版 pane tab / 新版 panellist），落到同一容器。",
  },
  {
    slot: "sidebar.settings",
    anchor: "#settings .scn-body, #settings .settings-body, #settings",
    className: "dsh-slot-settings",
    note: "侧栏里的设置入口内容：我们没有独立侧栏设置页，统一落到设置主体（内容本身就是一张设置卡）。",
  },
  {
    slot: "sidebar.footer.action",
    // VERIFIED against public/index.html: the right sidebar is `<aside id="rightSidebar">` containing
    // `<div class="rs-body">` (line 372/378). There is NO footer bar in our markup, so a plugin action
    // renders as another block inside rs-body — beside the panels, not in a footer. Claiming an
    // `#rsFoot` here (the first version of this entry did) would have passed the string check and
    // 404'd at runtime.
    anchor: "#rightSidebar .rs-body, .rs-body",
    className: "dsh-slot-rsfoot",
    note: "侧栏脚部动作按钮（dsh-mobile-plugin 的手机/电脑两颗图标）：我们的右栏没有脚部条，落到 rs-body 里作为并列的一块。",
  },
  {
    slot: "main",
    // VERIFIED: our page's single root container is `<div id="app">`. There is no `#main`.
    anchor: "#app, body",
    className: "dsh-slot-main",
    note: "整页路由槽：插件要占一整页（如移动端控制台）。我们把它作为主内容区里的一块，随页面滚动。",
  },
  {
    slot: "shell.quota-notice",
    anchor: "body",
    className: "dsh-slot-overlay",
    note: "全局配额提示条：页面级浮层，与 shell.overlay 同一个挂载位置。",
  },
  {
    slot: "plugins.bundle.config",
    anchor: "#settings .scn-body, #settings .settings-body, #settings",
    className: "dsh-slot-settings",
    note: "插件打包配置面板：内容是一张设置卡，落到设置主体。",
  },
  // ── slots our page genuinely has no counterpart for ────────────────────────────────────────
  // Registered explicitly with `anchor: null` so the gap message says "we know about this one and
  // chose not to place it" rather than "unknown slot name" — those are different problems.
  {
    slot: "conversation.composer.dock",
    anchor: null,
    className: "dsh-slot-unmapped",
    note: "会话输入框上方的扩展坞：我们没有可停靠的输入区（聊天流是只读的），无法安放。",
  },
  {
    slot: "conversation.input.dock",
    anchor: null,
    className: "dsh-slot-unmapped",
    note: "输入框底部停靠区：同上，我们的聊天输入不提供停靠位。",
  },
  {
    slot: "conversation.input.right",
    anchor: null,
    className: "dsh-slot-unmapped",
    note: "输入框右侧按钮位：我们的发送区是固定的，不允许插件插入按钮。",
  },
  {
    slot: "conversation.input.model.label",
    anchor: null,
    className: "dsh-slot-unmapped",
    note: "模型名标签旁的组件：我们不用 DSH 的模型选择条，没有这个锚点。",
  },
  {
    slot: "conversation.view",
    anchor: null,
    className: "dsh-slot-unmapped",
    note: "整段会话视图替换：我们的消息列表由自己的渲染器独占，不接受整段替换。",
  },
];

/** A slot a plugin asked for that this page has no place for. */
export interface SlotGap {
  readonly slot: string;
  readonly reason: string;
}

/** One mounted component, as the host created it. */
export interface MountedSlotEntry {
  readonly slot: string;
  readonly id: string;
  readonly node: SlotHostDomNode;
}

export interface SlotMountResult {
  readonly mounted: readonly MountedSlotEntry[];
  readonly gaps: readonly SlotGap[];
  /** Remove everything this call created. Safe to call twice. */
  dispose(): void;
}

/** Resolve `anchor` as a list of selectors (comma-separated, first hit wins), since our page has
 *  renamed containers across rounds and an exact selector is the one thing that keeps drifting. */
function resolveAnchor(dom: SlotHostDom, anchor: string): SlotHostDomNode | null {
  const parts = anchor.split(",");
  for (let i = 0; i < parts.length; i++) {
    const found = dom.query(parts[i].trim());
    if (found !== null) return found;
  }
  return null;
}

/**
 * Render every registered component into its page host.
 *
 * `render` is the caller's: it receives the plugin's component value plus the container element, and
 * does whatever mounting its UI layer needs. Returning nothing is fine — this layer only owns
 * placement and cleanup.
 */
export function mountSlotHosts(
  slots: ClientSlots,
  dom: SlotHostDom,
  render: (component: unknown, container: unknown) => void,
): SlotMountResult {
  const mounted: MountedSlotEntry[] = [];
  const gaps: SlotGap[] = [];

  for (const spec of SLOT_HOST_SPECS) {
    const entries: readonly SlotEntry[] = slots.get(spec.slot);
    if (entries.length === 0) continue;
    if (spec.anchor === null) {
      gaps.push({ slot: spec.slot, reason: "该 slot 在当前页面没有对应位置（mapping 里 anchor 为 null）" });
      continue;
    }
    const anchor = resolveAnchor(dom, spec.anchor);
    if (anchor === null) {
      // A real gap, reported with the selector that failed: "we have a mapping but this build's DOM
      // does not have the container" is a different problem from "we never mapped this slot".
      gaps.push({ slot: spec.slot, reason: "找不到容器：" + spec.anchor });
      continue;
    }
    for (const entry of entries) {
      const wrapper = dom.create("div");
      wrapper.setAttribute("data-dsh-slot", spec.slot);
      wrapper.setAttribute("data-dsh-id", entry.id);
      wrapper.addClass(spec.className);
      anchor.appendChild(wrapper);
      render(entry.component, wrapper.element);
      mounted.push({ slot: spec.slot, id: entry.id, node: wrapper });
    }
  }

  // Every slot name a plugin registered that this mapping does not know about. Reported, never
  // dropped silently: the next person needs to know a plugin wanted somewhere we did not build.
  const known = new Set(SLOT_HOST_SPECS.map((s) => s.slot));
  const seen = slots.list();
  for (const slotName of seen) {
    if (known.has(slotName)) continue;
    gaps.push({ slot: slotName, reason: "该 slot 名未在 SLOT_HOST_SPECS 里登记（plugin 注册成功但没有渲染位置）" });
  }

  let disposed = false;
  return {
    mounted: mounted,
    gaps: gaps,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = mounted.length - 1; i >= 0; i--) {
        try {
          mounted[i].node.remove();
        } catch (e) {
          // A node already detached by a page re-render is not an error.
        }
      }
      mounted.length = 0;
    },
  };
}
