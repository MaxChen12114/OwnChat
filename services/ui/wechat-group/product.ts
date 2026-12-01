/**
 * The group-chat product: the lifecycle, the builder and the header, plus the boot wiring.
 *
 * Boot, unchanged: the console button (`wechatGroupBtn`, or `wgConsoleBuildBtn` in the old console)
 * opens the builder, the header paints once immediately, and three listeners keep it honest —
 * `multi-agent:changed` and `character:changed` repaint it, and a document click closes the ⋯ menu.
 * There is no frozen facade: every entry point is internal to this product.
 * @module services/ui/wechat-group/product
 */
import type { WechatGroupDeps } from "./deps";
import { createGroupPort } from "./group";
import { createBuilderPort } from "./builder";
import { createHeaderPort } from "./header";

/** The three cross-factory calls: entering closes the builder, the menu opens it, both repaint. */
interface CrossRefs {
  close(): void;
  render(): void;
  open(): void;
}

/**
 * Build the group-chat product and start it.
 * @param deps - the platform surface resolved by the adapter.
 */
export function createWechatGroup(deps: WechatGroupDeps): void {
  // The factories reference each other: entering closes the builder and repaints the header, and
  // the header's "manage" item opens the builder. One ref object keeps the cycle readable.
  const refs: CrossRefs = { close: () => {}, render: () => {}, open: () => {} };
  const group = createGroupPort(deps, () => {
    refs.close();
    refs.render();
  });
  const builder = createBuilderPort(deps, group);
  const header = createHeaderPort(deps, group, () => refs.open());
  refs.close = () => builder.closeBuilder();
  refs.render = () => header.renderHeader();
  refs.open = () => builder.openBuilder();

  function wire(): void {
    const openBuilder = (): void => refs.open();
    const btn = deps.byId("wechatGroupBtn") || deps.byId("wgConsoleBuildBtn");
    if (btn) btn.addEventListener("click", openBuilder);
    refs.render();
    deps.onWin("multi-agent:changed", () => refs.render());
    deps.onWin("character:changed", () => refs.render());
    deps.onDoc("click", () => {
      const menu = deps.byId("wgMenu");
      if (menu) menu.classList.remove("open");
    });
  }

  if (deps.readyState() === "loading") deps.onDoc("DOMContentLoaded", wire);
  else wire();
}
