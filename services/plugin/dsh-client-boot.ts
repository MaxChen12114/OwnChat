// services/plugin/dsh-client-boot.ts — one-key mount for DSH client plugins, as a module.
//
// THE GOAL, IN THE OWNER'S WORDS
//
// "Can a DSH plugin be mounted one-key, the way it is in DSH's own page?" In DSH you drop a package
// into a directory and it appears. The server half already works that way here
// (services/plugin/node-host.ts scans `<data>/plugins/` at boot). This module is the browser-side
// equivalent: ask the host which packages have a browser half, then mount each one.
//
// WHY EACH ORDERING RULE EXISTS (every one of them failed once while being built)
//
//   1. The catalog is fetched AFTER DOMContentLoaded, never in the parser-blocking boot line.
//   2. React loads BEFORE the entry script: a factory that requires react during evaluation throws,
//      and the plugin's own try/catch turns that into silent nothing-on-screen.
//   3. `window.__ModuleLoader__` exists BEFORE the entry script (the bundle's LAST line registers).
//   4. Slot hosts resolve AFTER apply() — the plugin registers into slots during apply.
//   5. A page with NO plugins does NOTHING, not even fetch React.
//
// This module owns the orchestration only. The three pieces it drives are separate modules, each
// with its own owner: the registries (dsh-client-host), the mount sequence (dsh-client-mount), and
// the slot mapping (dsh-slot-hosts). Keeping them apart is what let each be tested alone.
//
// @module services/plugin/dsh-client-boot

import type { ClientCatalog, ClientCatalogEntry } from "./node-host.ts";
import { mountSlotHosts, type SlotHostDom, type SlotHostDomNode } from "./dsh-slot-hosts.ts";
import type { ClientMountResult } from "./dsh-client-mount.ts";

/** What the browser needs from its environment. Injected so this module is testable without a DOM. */
export interface ClientBootPorts {
  /** Fetch the host's plugin catalog. Rejects on failure; the caller treats that as "no plugins". */
  fetchCatalog(): Promise<ClientCatalog>;
  /** Mount one client entry by URL. The real implementation is dsh-client-mount's mount function. */
  mount(entryUrl: string): Promise<ClientMountResult>;
  /** The page's DOM, in the shape the slot mapping needs. */
  dom: SlotHostDom;
  /** Render a plugin component into a container. The page owns React; this module does not. */
  render(component: unknown, container: unknown): void;
  /** Diagnostics. */
  log?(message: string): void;
  warn?(message: string): void;
}

/** One plugin that was mounted successfully. */
export interface BootedPlugin {
  readonly id: string;
  readonly slots: number;
  readonly rendered: number;
  /** Slot names the plugin registered that this page has no place for. */
  readonly gaps: readonly string[];
}

export interface ClientBootResult {
  readonly plugins: readonly BootedPlugin[];
  /** Packages that have a client half but could not be mounted, with the reason. */
  readonly failed: readonly { readonly id: string; readonly error: string }[];
  /** Remove every rendered component. Safe to call twice. */
  dispose(): void;
}

/** Compose the URL for a package's client entry. `base` is host-provided (`/plugins/<dir>`), so a
 *  package's own directory layout stays the host's business, not this module's. */
export function clientEntryUrl(entry: ClientCatalogEntry): string {
  const base = typeof entry.base === "string" ? entry.base.replace(/\/+$/, "") : "";
  const rel = String(entry.clientEntry).replace(/^\/+/, "");
  return base + "/" + rel;
}

/**
 * Mount every package that has a browser half.
 *
 * Sequential, not parallel: each mount touches the SAME page globals (`__ModuleLoader__`, the slot
 * registry). Running two at once lets the second install a loader while the first is mid-
 * registration, and only one of them stays reachable. The cost is that two plugins take two round
 * trips — acceptable for a feature that runs once per page load.
 */
export async function bootClientPlugins(ports: ClientBootPorts): Promise<ClientBootResult> {
  const log = ports.log === undefined ? () => {} : ports.log;
  const warn = ports.warn === undefined ? () => {} : ports.warn;

  let catalog: ClientCatalog;
  try {
    catalog = await ports.fetchCatalog();
  } catch (e) {
    // A missing catalog endpoint is the normal state of a host without the plugin subsystem. Not a
    // warning: an install with no plugins must start as silently as it always did.
    log("catalog 不可用，按无插件处理：" + (e instanceof Error ? e.message : String(e)));
    return { plugins: [], failed: [], dispose() {} };
  }

  const mountable = catalog.plugins.filter((p) => p.admitted && p.clientEntry !== "");
  if (mountable.length === 0) {
    log("没有带客户端半区的插件");
    return { plugins: [], failed: [], dispose() {} };
  }
  log("发现 " + String(mountable.length) + " 个可挂载的客户端插件");

  const booted: BootedPlugin[] = [];
  const failed: Array<{ readonly id: string; readonly error: string }> = [];
  const disposers: Array<() => void> = [];

  for (const entry of mountable) {
    try {
      const url = clientEntryUrl(entry);
      const mounted = await ports.mount(url);
      if (mounted.plugins.length === 0) {
        failed.push({ id: entry.id, error: "入口未注册任何 DSH 模块（可能不是客户端插件）" });
        continue;
      }
      // Order rule 4: slots are complete only after apply().
      const placed = mountSlotHosts(mounted.slots, ports.dom, ports.render);
      disposers.push(placed.dispose);
      disposers.push(mounted.dispose);
      const gaps = placed.gaps.map((gap) => gap.slot + "：" + gap.reason);
      for (const gap of gaps) warn(entry.id + " 的 slot 未渲染：" + gap);
      booted.push({
        id: entry.id,
        slots: mounted.slots.size(),
        rendered: placed.mounted.length,
        gaps: placed.gaps.map((gap) => gap.slot),
      });
      log(entry.id + " 已挂载：" + String(placed.mounted.length) + " 个组件 / " + String(mounted.slots.size()) + " 个槽位");
    } catch (e) {
      // One broken plugin must not stop the others.
      const message = e instanceof Error ? e.message : String(e);
      failed.push({ id: entry.id, error: message });
      warn(entry.id + " 挂载失败：" + message);
    }
  }

  let disposed = false;
  return {
    plugins: booted,
    failed: failed,
    dispose() {
      if (disposed) return;
      disposed = true;
      for (let i = disposers.length - 1; i >= 0; i--) {
        try {
          disposers[i]();
        } catch (e) {
          // A removal that fails because the page already tore the node down is not an error.
        }
      }
      disposers.length = 0;
    },
  };
}

/** The browser globals `createPageDom` needs. Declared structurally so this module needs no DOM lib. */
export interface PageDomScope {
  querySelector(selector: string): unknown;
  createElement(tag: string): unknown;
}

/** Build the real DOM adapter a page passes to `bootClientPlugins`.
 *
 *  Every node operation goes through `Reflect`-style member lookup rather than a typed DOM call,
 *  because this module is compiled into a classic-script artifact with no DOM types. The record
 *  conversion is the same trick the rest of the plugin services use to read foreign objects. */
export function createPageDom(scope: PageDomScope): SlotHostDom {
  function methodsOf(v: unknown): Readonly<Record<string, unknown>> | null {
    if (typeof v !== "object" || v === null) {
      if (typeof v === "function") return Object.fromEntries(Object.entries(v));
      return null;
    }
    return Object.fromEntries(Object.entries(v));
  }

  function wrap(el: unknown): SlotHostDomNode | null {
    const methods = methodsOf(el);
    if (methods === null) return null;
    const appendChild = methods["appendChild"];
    const setAttribute = methods["setAttribute"];
    if (typeof appendChild !== "function" || typeof setAttribute !== "function") return null;
    const classList = methods["classList"];
    const parentNode = methods["parentNode"];
    return {
      element: el,
      appendChild(child) {
        const fn = methods["appendChild"];
        if (typeof fn === "function") (fn as (c: unknown) => void).call(el, child.element);
      },
      remove() {
        const removeFn = methods["remove"];
        if (typeof removeFn === "function") {
          (removeFn as () => void).call(el);
          return;
        }
        const parentMethods = methodsOf(parentNode);
        if (parentMethods === null) return;
        const removeChild = parentMethods["removeChild"];
        if (typeof removeChild === "function") (removeChild as (n: unknown) => void).call(parentNode, el);
      },
      setAttribute(name, value) {
        const fn = methods["setAttribute"];
        if (typeof fn === "function") (fn as (n: string, v: string) => void).call(el, name, value);
      },
      addClass(name) {
        const listMethods = methodsOf(classList);
        if (listMethods === null) return;
        const add = listMethods["add"];
        if (typeof add === "function") (add as (n: string) => void).call(classList, name);
      },
    };
  }

  return {
    query(selector) {
      return wrap(scope.querySelector(selector));
    },
    create(tag) {
      const node = wrap(scope.createElement(tag));
      if (node === null) throw new Error("createPageDom: createElement 返回的不是可用节点");
      return node;
    },
  };
}
