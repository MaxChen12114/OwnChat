/**
 * The mutation observer half: content rendered after the first pass is translated the same way.
 *
 * The 40 ms batch exists because a chat bubble mounts as dozens of small mutations; translating each
 * one at delivery time would run the dictionary per text node and fight the app's own rendering.
 *
 * One historical bug is pinned by the shape below: `ready` was a free variable here for as long as
 * the English UI was unreachable (the langKey hoisting bug kept it off), so every late mutation threw
 * a ReferenceError and late content silently stayed Chinese. The schedule gate asks the engine
 * (`svc.ready()`) — the only source of truth — instead of a page-global name.
 * @module lib/i18n/observer
 */
import type { I18nApi } from "../i18n";
import type { I18nDeps } from "./deps";
import type { I18nUiState } from "./state";
import type { TextPass } from "./text";

/** What the product calls: queue nodes, and attach the observer once. */
export interface ObserverController {
  schedule(nodes: Node[]): void;
  startObserver(): void;
}

/**
 * Build the observer controller.
 * @param deps - page ports (observe).
 * @param svc - the translation engine (ready gate).
 * @param state - the applying flag and the pending batch.
 * @param pass - the text pass applied to a queued node.
 * @returns The two entry points the product calls.
 */
export function createObserver(
  deps: I18nDeps,
  svc: I18nApi,
  state: I18nUiState,
  pass: TextPass,
): ObserverController {
  function schedule(nodes: Node[]): void {
    if (!svc.ready()) return;
    if (!state.pending) state.pending = [];
    for (let i = 0; i < nodes.length; i++) state.pending.push(nodes[i]);
    if (state.pendingTimer) return;
    state.pendingTimer = setTimeout(function () {
      const list = state.pending || [];
      state.pending = null;
      state.pendingTimer = null;
      state.applying = true;
      for (let i = 0; i < list.length; i++) {
        const n = list[i];
        if (!n || !n.isConnected) continue;
        pass.visit(n);
      }
      state.applying = false;
    }, 40);
  }

  function startObserver(): void {
    deps.observe(function (records) {
      if (state.applying) return;
      const batch: Node[] = [];
      for (let i = 0; i < records.length; i++) {
        const r = records[i];
        if (r.type === "childList") {
          for (let j = 0; j < r.addedNodes.length; j++) batch.push(r.addedNodes[j]);
        } else if (r.type === "characterData") {
          batch.push(r.target);
        } else if (r.type === "attributes") {
          batch.push(r.target);
        }
      }
      if (batch.length) schedule(batch);
    });
  }

  return { schedule: schedule, startObserver: startObserver };
}
