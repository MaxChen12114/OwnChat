/**
 * Plugin channel bridge: turns a plugin's declarative channel block into a normal `custom:`
 * provider in the existing registry. Deliberately no second provider store, no new `kind`, and no
 * request-path changes — chat, model fetching, sync and pricing keep consuming `cfw_providers_v3`.
 *
 * Ownership rules:
 *   · the provider id is derived from the channel id (`plugin-<channelId>`), so re-enabling a
 *     plugin updates the same entry instead of piling up duplicates;
 *   · the plugin owns endpoint/name/model seed, the user owns the API key and per-model switches;
 *   · dispose deletes the provider, which is what "停用插件" means in the UI. Keeping a keyed
 *     channel alive after its owner went away would leave a config nobody can explain.
 *
 * @module services/plugin/channel-bridge
 */

/** The subset of a registry provider this bridge reads; unknown fields survive untouched. */
export interface ChannelProvider {
  id: string;
  name: string;
  endpoint: string;
  apiKey: string;
  model: string;
  models: readonly unknown[];
  [key: string]: unknown;
}

/** Registry slice injected by the wiring; methods are the frozen providersSvc members. */
export interface ChannelProvidersPort {
  read(): { custom: readonly ChannelProvider[]; [key: string]: unknown };
  newCustom(patch: Record<string, unknown>): string;
  saveCustom(id: string, fields: Record<string, unknown>): boolean;
  deleteCustom(id: string): void;
}

/** Declarative channel block from plugin.json. No headers / session / fingerprint fields. */
export interface PluginChannelDef {
  id: string;
  name: string;
  endpoint: string;
  protocol?: string;
  model?: string;
  models?: readonly unknown[];
  supportsThinking?: boolean;
  thinkingStyle?: string;
  needsReasoningHistory?: boolean;
}

export interface ChannelInstallResult {
  providerId: string;
  key: string;
  created: boolean;
}

export interface ChannelStatus {
  installed: boolean;
  providerId: string;
  hasKey: boolean;
  endpoint: string;
  model: string;
  models: number;
}

export interface ChannelBridgeOptions {
  providers: ChannelProvidersPort;
}

export interface ChannelBridge {
  v: 1;
  install(pluginId: string, def: PluginChannelDef): ChannelInstallResult;
  remove(pluginId: string, def: PluginChannelDef): boolean;
  status(pluginId: string, def: PluginChannelDef): ChannelStatus;
  providerId(def: PluginChannelDef): string;
}

function providerIdFor(def: PluginChannelDef): string {
  return "plugin-" + String(def.id || "").trim();
}

function findProvider(providers: ChannelProvidersPort, id: string): ChannelProvider | null {
  const st = providers.read();
  const list = st && Array.isArray(st.custom) ? st.custom : [];
  for (let i = 0; i < list.length; i++) {
    if (list[i].id === id) return list[i];
  }
  return null;
}

export function createChannelBridge(opts: ChannelBridgeOptions): ChannelBridge {
  const providers = opts.providers;

  function install(pluginId: string, def: PluginChannelDef): ChannelInstallResult {
    const id = providerIdFor(def);
    if (!def || !def.id || !def.name || !/^https?:\/\//i.test(String(def.endpoint || ""))) {
      throw new Error("plugin " + pluginId + ": 渠道定义缺 id/name/endpoint");
    }
    const existing = findProvider(providers, id);
    const seedModels = Array.isArray(def.models) ? def.models.slice() : [];
    const fields: Record<string, unknown> = {
      name: def.name,
      endpoint: def.endpoint,
      supportsThinking: def.supportsThinking === true,
      thinkingStyle: typeof def.thinkingStyle === "string" ? def.thinkingStyle : "none",
      needsReasoningHistory: def.needsReasoningHistory === true,
    };
    // The plugin seeds the model list; once the user fetched the upstream catalogue, that list is
    // authoritative and a plugin update must not wipe it. Same for the selected model.
    if (!existing || !Array.isArray(existing.models) || existing.models.length === 0) {
      fields.models = seedModels;
    }
    if (!existing || !existing.model) fields.model = typeof def.model === "string" ? def.model : "";
    if (existing) {
      providers.saveCustom(id, fields);
    } else {
      fields.id = id;
      providers.newCustom(fields);
    }
    return { providerId: id, key: "custom:" + id, created: !existing };
  }

  function remove(pluginId: string, def: PluginChannelDef): boolean {
    const id = providerIdFor(def);
    if (!findProvider(providers, id)) return false;
    providers.deleteCustom(id);
    return true;
  }

  function status(pluginId: string, def: PluginChannelDef): ChannelStatus {
    const id = providerIdFor(def);
    const p = findProvider(providers, id);
    return {
      installed: !!p,
      providerId: id,
      hasKey: !!(p && typeof p.apiKey === "string" && p.apiKey),
      endpoint: p ? p.endpoint : (def && def.endpoint) || "",
      model: p ? p.model : "",
      models: p && Array.isArray(p.models) ? p.models.length : 0,
    };
  }

  return { v: 1, install: install, remove: remove, status: status, providerId: providerIdFor };
}
