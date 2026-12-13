// Browser wiring for services/ui/settings-agent-tools.ts: localStorage and the non-`__` global.
// Mode whitelist, round ceiling and tool-profile rules live in the emitted TS product.
(function () {
  // The instance carries the group declaration too (AgentToolsApi.RP_CAP_GROUPS): both the settings
  // card and the character-agent run path read it from here, so there is exactly one list.
  window.settingsAgentTools = createAgentTools({
    getItem: function (key) {
      try { return window.localStorage.getItem(key); } catch (e) { return null; }
    },
    setItem: function (key, value) {
      try { window.localStorage.setItem(key, value); } catch (e) { swallow("wiring.settings-agent-tools", e); }
    },
    removeItem: function (key) {
      try { window.localStorage.removeItem(key); } catch (e) { swallow("wiring.settings-agent-tools", e); }
    },
  });
})();

import type * as UiSettingsAgentTools from "../../../services/ui/settings-agent-tools.ts";
declare const createAgentTools: typeof UiSettingsAgentTools.createAgentTools;
export type {};
