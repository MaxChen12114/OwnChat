/**
 * The `Window` members the image workshop slice reads or publishes, declared once so
 * `services/image/embed/deps.ts` can name them without an assertion.
 *
 * `imageChannelsSvc` is already declared by services/tools/agent/tools/window.d.ts (the tools slice
 * reads the same registry global); redeclaring it here with another type would be a duplicate
 * property error, so this file only adds the two names this slice owns. The runtime contracts, not
 * wishes: each entry names where the global is assigned.
 */
import type { ImageCommonFacade } from "./deps";
import type { ImageStudioProduct } from "../embed";

declare global {
  interface Window {
    /** tooling/l0/wiring/image-common.js → services/image/common.ts + the browser HTTP shell. The
     *  workshop and the text pipeline read the same object; the intersection is the union of the two
     *  declared faces. */
    imageCommonSvc?: ImageCommonFacade & import("../common/facade").ImageCommonProduct & import("../chat").ImageCommonLike;
    /** This slice's adapter publishes the product's six members (the boot half included). */
    imageStudioSvc?: ImageStudioProduct;
  }
}

export {};
