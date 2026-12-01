/**
 * Shared mutable state of the deploy card.
 *
 * The old wiring kept these as four module-level `var`s: the validated pack currently in the
 * editor, whether the current inputs have been previewed (the run button previews first, then asks
 * for confirmation), whether a run/rollback is in flight (the buttons are disabled meanwhile), and
 * whether the manifest subscription is already installed (it must be claimed once, even when the
 * manifest never arrives).
 *
 * @module services/ui/settings-deploy/state
 */
import type { DeployPack } from "./deps";

export interface DeployState {
  /** The pack whose inputs/steps are on screen; null before the first successful load. */
  pack: DeployPack | null;
  /** The current input values have been previewed; the next Run click confirms instead. */
  previewed: boolean;
  /** A run or rollback is in flight. */
  running: boolean;
  /** The manifest `onChange` subscription has been installed. */
  wiredManifest: boolean;
}

/** One fresh state object per mount. */
export function createDeployState(): DeployState {
  return { pack: null, previewed: false, running: false, wiredManifest: false };
}
