// Browser adapter, appended by tooling/l0/emit.mjs. Engine: services/local/pc-settings-card.ts (card
// markup, placement, health line, failure copy, the three toggle plans); the mount, the fetch call,
// the listeners and every platform read live in the typed factory under
// services/local/pc-settings-card/ (deps.ts is the only window reader). This file owns the eight
// storage-key literals and the start call.
(function (g) {
  "use strict";

  var KEYS = {
    unlocked: "cfw_unlocked_v1",
    enabled: "cfw_pc_enabled_v1",
    skip: "cfw_pc_skip_confirm_v1",
    token: "cfw_unlock_token_v1",
    auth: "cfw_auth_token_v1",
    desk: "cfw_desk_url_v1",
    deskOn: "cfw_desk_enabled_v1",
    bridge: "cfw_pc_bridge_token_v1",
  };

  startPcSettingsCard(resolvePcSettingsDeps(g), KEYS);
})(window);

import type * as PcSettingsCardDeps from "../../../services/local/pc-settings-card/deps.ts";
declare const resolvePcSettingsDeps: (platform: Window) => PcSettingsCardDeps.PcSettingsDeps;
declare const startPcSettingsCard: (deps: PcSettingsCardDeps.PcSettingsDeps, keys: PcSettingsCardDeps.PcStorageKeys) => void;
export type {};
