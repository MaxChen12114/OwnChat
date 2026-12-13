/**
 * The conversation-list product: the mount, the rows and the boot sequence.
 *
 * Refresh strategy, unchanged: an 8s poll plus the signature comparison (unchanged content means no
 * repaint, so hover and in-flight renames are never disturbed), plus immediate repaints on
 * character:changed / multi-agent:changed / chat-merged / chat-conflict / cfw:conv-turns / focus /
 * visibility. 2026-10-09: the first frame is forced so a background reload / cold start still draws
 * the skeleton; `focus` used to pass `render` directly (the event object became the `force`
 * argument, accidentally correct because truthy), now explicit.
 * @module services/ui/conv-list/product
 */
import type { ConvListDeps, ConvListEl } from "./deps";
import { createConvListState } from "./state";
import { createConvListMount } from "./mount";
import { createConvListRows } from "./rows";
import { CL_POLL_MS } from "../conv-list";

/** The `hostApi.provide("convList", ...)` member face. */
export interface ConvListApi {
  refresh(): void;
  mount(): ConvListEl | null;
}

/**
 * Build the conversation-list product and start it.
 * @param deps - the platform surface resolved by the adapter.
 * @returns The two-name api the page refreshes through.
 */
export function createConvList(deps: ConvListDeps): ConvListApi {
  const state = createConvListState();
  const mountPort = createConvListMount(deps, state);
  const rows = createConvListRows(deps, state, mountPort.mount);

  function start(): void {
    mountPort.mount();
    // 2026-10-09: first frame is forced — a background reload / cold start must still draw the
    // skeleton.
    rows.render(true);
    deps.every(() => rows.render(), CL_POLL_MS); // signature-gated; unchanged content does not repaint
    // 2026-10-05(A-4): dropped "conversations:changed" — no dispatcher anywhere in the repo, dead
    // listener. Instant refresh is these five (all with real dispatchers) plus the poll fallback.
    ["character:changed", "multi-agent:changed", "chat-merged", "chat-conflict", "cfw:conv-turns"].forEach((ev) => {
      deps.onWin(ev, () => {
        state.lastSig = "";
        rows.render();
      });
    });
    deps.onWin("focus", () => {
      rows.render(true);
    });
    deps.onDoc("visibilitychange", () => {
      if (!deps.hidden()) rows.render(true);
    });
  }

  // The first paint carries copy; wait for the catalog so the sidebar never shows raw keys.
  const boot = (): void => { deps.copyReady(start); };
  if (deps.readyState() === "loading") deps.onDoc("DOMContentLoaded", boot);
  else boot();

  return {
    refresh() {
      state.lastSig = "";
      rows.render(true);
    },
    mount: mountPort.mount,
  };
}
