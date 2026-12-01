/**
 * The frame product assembly: the controller over the resolved ports, shaped exactly like the frozen
 * `panelSvcFrame` global the tab host reads.
 *
 * The old wiring built this object inline at the bottom of its IIFE. The split keeps the shape —
 * `v`, `MODES` and the eight members, in that order — because
 * `services/panel/host/deps.ts` narrows the global with `PanelFramePort` and the tab host calls
 * `mount`/`post`/`setVisible` by name.
 * @module services/panel/frame/product
 */
import { PANEL_FRAME_VERSION } from "../panel-frame";
import { FRAME_MODES, createFrameController } from "./frame";
import type { FrameController } from "./frame";
import { createFrameState } from "./state";
import type { FrameDeps } from "./deps";

/** The published facade: the controller plus the version and the mode table it was built with. */
export interface PanelFrameFacade extends FrameController {
  readonly v: number;
  readonly MODES: { readonly trusted: string; readonly hostHtml: string; readonly external: string };
}

/** What the wiring adapter publishes. */
export interface FrameProduct {
  readonly facade: PanelFrameFacade;
}

/**
 * Build the frame product over one dependency object.
 * @param deps - DOM and timer ports resolved by the adapter.
 * @returns The facade the adapter assigns to `window.panelSvcFrame`.
 */
export function createFrameProduct(deps: FrameDeps): FrameProduct {
  const controller = createFrameController(deps, createFrameState());
  return {
    facade: {
      v: PANEL_FRAME_VERSION,
      MODES: FRAME_MODES,
      mount: controller.mount,
      unmount: controller.unmount,
      current: controller.current,
      post: controller.post,
      resize: controller.resize,
      setVisible: controller.setVisible,
      hasFrame: controller.hasFrame,
      on: controller.on,
    },
  };
}
