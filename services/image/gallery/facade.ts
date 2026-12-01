/**
 * The gallery product: the five members `window.hostApi.get("gallery")` has always exposed, built
 * from the store and the view.
 *
 * `favorite` is the only multi-step action: add + persist + cache bytes (store), then repaint and
 * toast (view + the shared feedback). The order is the old one, so a favourite always appears even
 * when the download fails — the tile just falls back to the provider URL.
 * @module services/image/gallery/facade
 */
import type { GalleryDeps } from "./deps";
import type { GalleryItem } from "../gallery";
import type { GalleryStore } from "./store";
import type { GalleryView } from "./view";
import { createGalleryStore } from "./store";
import { createGalleryView } from "./view";

/** The public surface of the gallery; the adapter provides exactly these names. */
export interface GalleryProduct {
  favorite(srcUrl: string, info?: Record<string, unknown>): Promise<GalleryItem | null>;
  remove(id: string): void;
  pull(): void;
  items(): GalleryItem[];
  open(): void;
}

/** The product plus the boot pass the adapter runs on DOM ready. */
export interface GalleryRuntime {
  product: GalleryProduct;
  watch(): void;
}

/**
 * @param deps - the resolved dependency object.
 * @returns The product the adapter provides plus the mount pass.
 */
export function createGallery(deps: GalleryDeps): GalleryRuntime {
  const store = createGalleryStore(deps);
  // The tile's delete calls the product remove, which repaints; the view is built before the
  // product, so the action goes through this one-slot holder.
  const actions: { remove(id: string): void } = {
    remove: function (id: string) {
      if (store.remove(id)) view.renderGrid();
    },
  };
  const view: GalleryView = createGalleryView(deps, store, actions);

  async function favorite(srcUrl: string, info?: Record<string, unknown>): Promise<GalleryItem | null> {
    const item = await store.favorite(srcUrl, info);
    if (!item) return null;
    view.renderGrid();
    deps.toast("已收藏到本地画廊");
    return item;
  }

  function remove(id: string): void {
    actions.remove(id);
  }

  function open(): void {
    const b = deps.dom.byId("galToggleBtn");
    if (b) {
      b.click();
      return;
    }
    const studio = deps.services.studio;
    if (studio && studio.open) {
      studio.open();
      setTimeout(function () {
        const b2 = deps.dom.byId("galToggleBtn");
        if (b2) b2.click();
      }, 300);
    }
  }

  const product: GalleryProduct = {
    favorite: favorite,
    remove: remove,
    pull: function () {
      view.renderGrid();
    },
    items: function () {
      return store.items();
    },
    open: open,
  };

  return { product: product, watch: view.watch };
}
