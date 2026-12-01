/**
 * The choices product: one facade object, one panel, one scanner.
 *
 * The facade keeps the exact member set the old `window.choicesSvc` literal had — including the two
 * mutable fields, because `autopilot.js` toggles `autoScan` and reads the last parse back through
 * `getLastOptions()`. The scanner and the facade therefore share *one* state object: the facade
 * itself. A plain copy would let `choicesSvc.autoScan = false` stop reaching the scan loop.
 * @module services/ui/choices/product
 */
import type { ChoicesDeps } from "./deps";
import { createChoicesPanel } from "./panel";
import type { RenderOpts } from "./panel";
import { createScanner } from "./scan";
import type { ChoicesFacadeState } from "./scan";
import type { ChParse } from "../choices";

/** The `window.choicesSvc` member face. */
export interface ChoicesApi extends ChoicesFacadeState {
  parseChoices(text: unknown): ChParse;
  renderChoices(options: unknown[] | null | undefined, opts?: RenderOpts): unknown;
  clearChoices(): void;
  parseAndRender(rawText: unknown, opts?: RenderOpts): ChParse;
  getLastOptions(): unknown[];
}

/**
 * Build the choices product.
 * @param deps - the platform surface resolved by the adapter.
 * @returns The facade the page reads as `window.choicesSvc`.
 */
export function createChoices(deps: ChoicesDeps): ChoicesApi {
  const panel = createChoicesPanel(deps);
  const api: ChoicesApi = {
    parseChoices: panel.parseChoices,
    renderChoices: panel.renderChoices,
    clearChoices: panel.clearChoices,
    parseAndRender: panel.parseAndRender,
    // 2026-09-10: cache of the most recently parsed options. Once the tags are stripped from the
    // bubble, re-parsing the bubble text yields nothing — autopilot's semi-auto pause reads its
    // real options back from this cache (see autopilot.js renderPauseExits).
    lastOptions: [],
    getLastOptions() {
      return (api.lastOptions || []).slice();
    },
    autoScan: true,
  };
  // One object, two views: the scanner mutates the very fields the page reads.
  const scanner = createScanner(deps, panel, api);

  if (deps.readyState() === "loading") deps.onDoc("DOMContentLoaded", scanner.wire);
  else scanner.wire();
  return api;
}
