/**
 * services/model-router/byo-provider.ts — the active custom-provider facade (`window.byoProviderSvc`).
 *
 * Why this lives with the provider registry instead of the settings panel: the facade is read on the
 * chat send path (`services/chat/app/send.ts` / `agent.ts`) and by the runtime port resolver, i.e.
 * before any user opens settings. It was published by settings.js only because the old single
 * settings IIFE happened to own the `cfw_byo_providers_v2` fallback. Keeping that ownership would
 * force the whole 300 KB settings product into the critical boot layer, so the facade moved here: a
 * pure, DOM-free read of the registry (`providersSvc.byoSnapshot`) with the v2 localStorage fallback
 * for an old cached page. The settings card still writes through providersSvc; it reads nothing from
 * this file.
 *
 * The precedence is the old one, byte for byte: a present `byoSnapshot` wins even when it answers
 * null (a migrated user with no active custom channel must not be resurrected by a stale v2 key);
 * the localStorage fallback runs only when the registry member is missing or throws.
 * @module services/model-router/byo-provider
 */

/** One active custom provider: the endpoint+model pair the request path needs. */
export interface ByoModel {
  id: string;
  name?: string;
  endpoint: string;
  model: string;
  supportsThinking?: boolean;
  needsReasoningHistory?: boolean;
  models?: unknown[];
  apiKey?: string;
}

/** The page ports this facade needs; resolved once by the wiring, read per call. */
export interface ByoProviderPorts {
  /** `providersSvc`, read per call (the registry is published by an earlier boot script). */
  providers(): unknown;
  /** localStorage read; a throwing store answers null. */
  read(key: string): string | null;
  /** The shared silent-catch sink: an absent registry member must not break a send. */
  swallow(tag: string, e: unknown): void;
}

/** The frozen facade shape: `get()` returns the active custom provider or null. */
export interface ByoProviderFacade {
  get(): ByoModel | null;
}

/** unknown JSON → plain-object view; null, arrays and scalars become an empty object. */
function recOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const entries = Object.entries(value);
    for (let i = 0; i < entries.length; i++) out[entries[i][0]] = entries[i][1];
  }
  return out;
}

/**
 * One record → the facade's model shape. Endpoint and model are the two members the request path
 * requires; a row missing either is "no active provider", not a half-built endpoint.
 */
function modelOf(value: unknown): ByoModel | null {
  const rec = recOf(value);
  if (typeof rec.endpoint !== "string" || !rec.endpoint) return null;
  if (typeof rec.model !== "string" || !rec.model) return null;
  const out: ByoModel = {
    id: typeof rec.id === "string" ? rec.id : "",
    endpoint: rec.endpoint,
    model: rec.model,
    supportsThinking: !!rec.supportsThinking,
    needsReasoningHistory: !!rec.needsReasoningHistory,
    models: Array.isArray(rec.models) ? rec.models : [],
  };
  if (typeof rec.name === "string") out.name = rec.name;
  if (typeof rec.apiKey === "string" && rec.apiKey) out.apiKey = rec.apiKey;
  return out;
}

/** The v2 localStorage fallback: only an explicitly active entry may take over a request. */
function legacyModelOf(raw: string | null): ByoModel | null {
  if (!raw) return null;
  const parsed: unknown = JSON.parse(raw);
  const o = recOf(parsed);
  const list = Array.isArray(o.providers) ? o.providers : [];
  const activeId = o.activeId;
  if (!activeId) return null;
  let picked: unknown = null;
  for (let i = 0; i < list.length; i++) {
    const p = recOf(list[i]);
    if (p.id === activeId) picked = list[i];
  }
  return modelOf(picked);
}

/**
 * Build the facade.
 * @param ports - registry lookup, storage read and the swallow sink, resolved by the adapter.
 * @returns The object published as `window.byoProviderSvc`.
 */
export function createByoProviderFacade(ports: ByoProviderPorts): ByoProviderFacade {
  return {
    get(): ByoModel | null {
      const providers = ports.providers();
      if (providers && typeof providers === "object") {
        const snapshot = Reflect.get(providers, "byoSnapshot");
        if (typeof snapshot === "function") {
          try {
            return modelOf(Reflect.apply(snapshot, providers, []));
          } catch (e) {
            ports.swallow("model-router.byo-provider", e);
          }
        }
      }
      try {
        return legacyModelOf(ports.read("cfw_byo_providers_v2"));
      } catch (e) {
        ports.swallow("model-router.byo-provider", e);
      }
      return null;
    },
  };
}
