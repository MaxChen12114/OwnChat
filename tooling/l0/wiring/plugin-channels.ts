// Browser wiring for services/plugin/channels.ts. The factory is published, not an instance: the
// loader owns the lifecycle and creates one bridge bound to the frozen providersSvc.
(function (g) {
  "use strict";
  if (g.pluginChannels) return;
  g.pluginChannels = { v: 1, create: createChannelBridge };
})(window);

import type * as PluginChannels from "../../../services/plugin/channels.ts";
declare const createChannelBridge: typeof PluginChannels.createChannelBridge;
export type {};
