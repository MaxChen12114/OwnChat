// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/image/channels-ui.ts (the list
// labels, the draft rules and the probe shape) plus the typed markup/panel modules under
// services/image/channels-ui/; this file owns the boot gate and the settings event.
//
// Layout mirrors the chat channel card: channel list on the left, details on the right. The list is
// data, so the preset is just one row. Saving is not switching — only "use this channel" changes the
// active one, which is why adding a channel cannot knock the current one out.
//
// Loads after the channel registry; mounted when settings opens. G1 (2026-11-26): the settings card
// asks through the DOM (dataset flag + event), not a frozen window global.
(function () {
  'use strict';
  // The dataset guard keeps the product idempotent if loaded twice.
  if (document.documentElement.dataset.imageChannelsUi === "1") return;
  var deps = resolveChannelsUiDeps();
  if (!deps) return;

  var panel = initImageChannelsUi(deps);
  document.documentElement.dataset.imageChannelsUi = "1";
  document.addEventListener("cfw:mount-image-channels", function () {
    try { panel.mount(); } catch (e) { swallow("wiring.image-channels-ui", e); }
  });
})();

import type * as ChannelsUiDeps from "../../../services/image/channels-ui/deps.ts";
import type * as ChannelsUiPanel from "../../../services/image/channels-ui/panel.ts";
declare const initImageChannelsUi: (deps: ChannelsUiDeps.ChannelsUiDeps) => ChannelsUiPanel.ChannelsPanel;
declare const resolveChannelsUiDeps: typeof ChannelsUiDeps.resolveChannelsUiDeps;
export type {};
