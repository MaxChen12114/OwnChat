/**
 * Model catalog: which models the picker offers, which one is selected, where an empty list is
 * refilled from, and how a dead model is healed.
 *
 * The catalog owns no storage: every source arrives through {@link ModelCatalogPorts} and is read
 * at call time, except the `/config.js` pool, which is snapshotted at create time as a fallback.
 * That split is deliberate — the picker must see a model switched on in settings without a reload,
 * while the snapshot keeps the first paint from flashing empty.
 *
 * `create(host)` keeps the historical host contract (`getMode` / `refreshModels` / `toast` /
 * `lsModelKey`) so call sites in app.js stay untouched; the browser adapter and the frozen global
 * live in tooling/l0/wiring/model-catalog.js.
 * @module services/model-router/model-catalog
 */

/** Key-value storage port: localStorage in the browser, a Map in the Node tests. */
export interface KvStorage {
  getItem(key: string): string | null;
  setItem(key: string, value: string): void;
}

/** Read surface of the provider registry. A missing member means "not wired", not "empty". */
export interface ProviderRegistryLike {
  effectiveKey?(mode: string): unknown;
  modelsAll?(key: string): unknown;
  presetMeta?(id: string): { defaultModel?: unknown } | null | undefined;
  fetchModels?(key: string): Promise<unknown>;
  activePresetId?(): unknown;
}

/** Minimal auth surface; only the token is consulted. */
export interface AuthLike {
  getToken?(): string | null | undefined;
}

/** DOM surface the reselect button needs: created elements plus the target bubble. */
export interface CatalogDocEl {
  style: { cssText?: string };
  className?: string;
  textContent?: string;
  type?: string;
  addEventListener(t: string, fn: () => void): void;
  appendChild(el: unknown): unknown;
}

export interface CatalogDoc {
  createElement(tag: string): CatalogDocEl;
}

export interface CatalogAiRow {
  bubble?: { querySelector(sel: string): unknown; appendChild(el: unknown): unknown } | null;
}

/** Environment ports, injected by the wiring layer. */
export interface ModelCatalogPorts {
  storage: KvStorage;
  providers(): ProviderRegistryLike | null;
  auth(): AuthLike | null;
  appModelsFree(): unknown;
  appModelsFast(): unknown;
  appDefaultModelFree(): unknown;
  appDefaultModelFast(): unknown;
  openSettingsCat(cat: string): void;
  doc(): CatalogDoc | null;
  alertMsg(msg: string): void;
  /** Render a `{ key, params }` descriptor; this module is the picker's presentation half. */
  tCopy(copy: unknown): string;
}

/** Host hooks from the historical `create(host)` contract; every field is optional. */
export interface ModelCatalogHost {
  getMode?(): string;
  refreshModels?(): void;
  toast?(msg: string, ms?: number): void;
  lsModelKey?: string;
}

/**
 * Version of the per-mode model cache (`cfw_models_free_v1` / `cfw_models_fast_v1`).
 * A stored envelope with a different version is ignored, not merged — a future writer may have
 * changed the entry shape, and half-reading it would put junk in the picker.
 */
export const MODEL_CACHE_VERSION = 1;

/** Entry cap per mode. The picker is a list, not a dump; a runaway upstream list is truncated. */
export const MODEL_CACHE_MAX = 300;

/** One mode's cached list and when it was fetched. */
export interface ModelCacheEntry {
  at: number;
  models: Record<string, unknown>[];
}

/** Narrow an unknown to a plain record without asserting. */
function cacheRec(value: unknown): Record<string, unknown> | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  return toRec(value);
}

/**
 * Sanitize a cached model list: ids are required and bounded, labels are bounded, extra fields are
 * limited to the three the picker reads (`recommended`, `description`). Duplicates are dropped so a
 * corrupt cache cannot render the same model twice.
 */
export function sanitizeCachedModels(list: unknown): Record<string, unknown>[] {
  const src = Array.isArray(list) ? list : [];
  const out: Record<string, unknown>[] = [];
  const seen: { [id: string]: number } = {};
  for (let i = 0; i < src.length; i++) {
    if (out.length >= MODEL_CACHE_MAX) break;
    const raw = src[i];
    let id = "";
    let label = "";
    if (typeof raw === "string") {
      id = raw.trim();
      label = id.indexOf("/") >= 0 ? String(id.split("/").pop()) : id;
    } else {
      const rec = cacheRec(raw);
      if (!rec) continue;
      id = typeof rec.id === "string" ? rec.id.trim() : "";
      label = typeof rec.label === "string" ? rec.label : "";
    }
    if (!id || id.length > 200 || seen[id]) continue;
    seen[id] = 1;
    const row: Record<string, unknown> = {
      id: id,
      label: (label || (id.indexOf("/") >= 0 ? String(id.split("/").pop()) : id)).slice(0, 200),
    };
    const rec = cacheRec(raw);
    if (rec) {
      if (rec.recommended === true) row.recommended = true;
      if (typeof rec.description === "string" && rec.description) row.description = rec.description.slice(0, 500);
    }
    out.push(row);
  }
  return out;
}

/**
 * Read one mode's cache. Accepts the versioned envelope and the pre-version bare array (an
 * existing user keeps their dropdown until the next fetch rewrites the key); broken JSON, a
 * non-object body, a different `v`, or an empty model list answer null so the caller falls back to
 * the built-in pool instead of painting a half-read cache.
 */
export function parseModelCache(raw: string | null | undefined): ModelCacheEntry | null {
  if (!raw) return null;
  let data: unknown = null;
  try { data = JSON.parse(raw); } catch (e) { return null; }
  let at = 0;
  let modelsRaw: unknown = null;
  if (Array.isArray(data)) {
    modelsRaw = data;
  } else {
    const rec = cacheRec(data);
    if (!rec) return null;
    if (rec.v !== MODEL_CACHE_VERSION) return null;
    at = typeof rec.at === "number" && isFinite(rec.at) ? rec.at : 0;
    modelsRaw = rec.models;
  }
  const models = sanitizeCachedModels(modelsRaw);
  if (!models.length) return null;
  return { at: at, models: models };
}

/** Serialize one mode's list into the cache envelope; the only writer of the key. */
export function serializeModelCache(models: unknown, at: number): string {
  return JSON.stringify({
    v: MODEL_CACHE_VERSION,
    at: isFinite(at) ? at : 0,
    models: sanitizeCachedModels(models),
  });
}

/**
 * Group picker entries by vendor prefix: `vendor/model` lands under `vendor`, a bare id stays flat
 * with an empty vendor. Group order follows first appearance, so the list does not reshuffle as the
 * catalog grows.
 */
export function groupModelsForSelect(models: unknown): { vendor: string; models: unknown[] }[] {
  const list = Array.isArray(models) ? models : [];
  const vendorOf = function (id: unknown): string {
    return (String(id).indexOf("/") >= 0 ? String(id).split("/")[0] : "");
  };
  const groups = new Map<string, unknown[]>();
  for (const m of list) {
    const v = vendorOf((m && typeof m === "object") ? toRec(m).id : undefined);
    if (!groups.has(v)) groups.set(v, []);
    groups.get(v).push(m);
  }
  const out: { vendor: string; models: unknown[] }[] = [];
  for (const [v, arr] of groups) out.push({ vendor: v, models: arr });
  return out;
}

function toRec(o: object): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(o)) out[k] = v;
  return out;
}

export function createModelCatalog(ports: ModelCatalogPorts, host: ModelCatalogHost | null | undefined) {
  host = host || {};
  const getMode = typeof host.getMode === "function" ? host.getMode : function () { return "free"; };
  const refreshModels = typeof host.refreshModels === "function" ? host.refreshModels : function () {};
  const toast = typeof host.toast === "function" ? host.toast : function () {};
  const lsModelKey = host.lsModelKey || "cfw_model";

  // The worker's /config.js is the only source; the snapshot below is a fallback, never a seed.
  const MODELS_FREE = ports.appModelsFree() || [];
  const MODELS_FAST = ports.appModelsFast() || [];
  const MODEL_PLACEHOLDERS: { [k: string]: number } = { "__free_placeholder__": 1, "__fast_placeholder__": 1 };
  function isPlaceholderModel(id: unknown): boolean {
    return !!MODEL_PLACEHOLDERS[String(id || "").trim()];
  }
  function modelPoolKey(mode: string): string {
    return mode === "fast" ? "cfw_models_fast_v1" : "cfw_models_free_v1";
  }
  // Strings become {id,label}; objects pass through untouched so extra fields (recommended,
  // description) reach the picker. Placeholders are dropped here, not at render time.
  function normalizeModelList(list: unknown): object[] {
    return (Array.isArray(list) ? list : []).map(function (m) {
      if (typeof m === "string") {
        return { id: m, label: (m.indexOf("/") >= 0 ? m.split("/").pop() : m) };
      }
      return m;
    }).filter(function (m) {
      const id = (m && typeof m === "object") ? toRec(m).id : (typeof m === "string" ? m : undefined);
      return m && id && !isPlaceholderModel(id);
    });
  }
  function getRuntimeModels(mode: string): object[] {
    // Active channel wins: its enabled models beat the mode pool. If the channel did return a
    // list but every model is switched off, only the channel default survives — falling back to
    // the mode pool here would silently override an all-off decision.
    try {
      const pv = ports.providers();
      if (pv && typeof pv.effectiveKey === "function" && typeof pv.modelsAll === "function") {
        const key = pv.effectiveKey(mode);
        const allRaw = key ? pv.modelsAll(String(key)) : [];
        const all = Array.isArray(allRaw) ? allRaw : [];
        if (all.length) {
          const enabled = all.filter(function (m) { return (m && typeof m === "object") ? !!toRec(m).enabled : false; });
          if (enabled.length) return normalizeModelList(enabled);
          const meta = ((typeof key === "string" && String(key).indexOf("preset:") === 0) && typeof pv.presetMeta === "function")
            ? pv.presetMeta(String(key).slice(7)) : null;
          const dm = (meta && typeof meta === "object") ? meta.defaultModel : null;
          return dm ? [{ id: String(dm), label: String(dm) }] : [];
        }
      }
    } catch (e) { swallow("model-router.model-catalog", e); }
    const base = normalizeModelList(mode === "fast" ? (ports.appModelsFast() || MODELS_FAST) : (ports.appModelsFree() || MODELS_FREE));
    // Last successful /api/models answer for this mode, read synchronously: the second visit
    // paints real model names before any network call. A corrupt or foreign-version cache is
    // ignored (null) and the built-in pool shows instead.
    try {
      const cached = parseModelCache(ports.storage.getItem(modelPoolKey(mode)));
      if (cached && cached.models.length) return cached.models;
    } catch (e) { swallow("model-router.model-catalog", e); }
    return base;
  }
  function runtimeDefaultModel(mode: string, models: unknown): string {
    // Precedence: channel default (preset metadata) > /config.js value > first entry. A channel
    // default that is absent from the current list is ignored rather than forced into the picker.
    try {
      const pv = ports.providers();
      if (pv && typeof pv.effectiveKey === "function" && typeof pv.presetMeta === "function") {
        const key = pv.effectiveKey(mode);
        if (key && String(key).indexOf("preset:") === 0) {
          const meta = pv.presetMeta(String(key).slice(7));
          const dm = (meta && typeof meta === "object") ? meta.defaultModel : null;
          const mArr = Array.isArray(models) ? models : [];
          if (dm && mArr.some(function (m) { return (m && typeof m === "object") ? toRec(m).id === dm : false; })) return String(dm);
        }
      }
    } catch (e) { swallow("model-router.model-catalog", e); }
    const configured = mode === "fast" ? ports.appDefaultModelFast() : ports.appDefaultModelFree();
    const modelsArr = Array.isArray(models) ? models : [];
    if (configured && !isPlaceholderModel(configured) && modelsArr.some(function (m) { return (m && typeof m === "object") ? toRec(m).id === configured : false; })) return String(configured);
    const first = modelsArr[0];
    return (first && typeof first === "object" && toRec(first).id) ? String(toRec(first).id) : "";
  }
  async function autoFetchModelsForMode(mode: string): Promise<boolean> {
    // Channel fetch first (per-model switches live in the v3 registry); on failure or when the
    // registry is absent, fall back to the mode endpoint. Returns whether anything was written.
    try {
      const pv = ports.providers();
      if (pv && typeof pv.effectiveKey === "function" && typeof pv.fetchModels === "function") {
        const key = pv.effectiveKey(mode);
        if (key) {
          const res = await pv.fetchModels(String(key));
          if (res && typeof res === "object" && toRec(res).ok) { if (mode === getMode()) refreshModels(); return true; }
        }
      }
    } catch (e) { swallow("model-router.model-catalog", e); }
    try {
      const headers: Record<string, string> = {};
      try {
        const au = ports.auth();
        const tk = (au && typeof au.getToken === "function") ? au.getToken() : null;
        if (tk) headers.Authorization = "Bearer " + tk;
      } catch (e) { swallow("model-router.model-catalog", e); }
      const r = await fetch("/api/models?mode=" + encodeURIComponent(mode), { headers: headers });
      const d = await r.json().catch(function () { return null; });
      const models = normalizeModelList(d && typeof d === "object" ? toRec(d).models : null);
      if (!r.ok || !models.length) return false;
      // The mode's list is cached under a versioned envelope: the next visit fills the picker
      // from it synchronously, without waiting for this request. A failed fetch above returns
      // before this line, so the previous cache survives an upstream outage.
      ports.storage.setItem(modelPoolKey(mode), serializeModelCache(models, Date.now()));
      const cur = ports.storage.getItem(lsModelKey);
      if (!cur || isPlaceholderModel(cur) || !models.some(function (m) { return (m && typeof m === "object") ? toRec(m).id === cur : false; })) {
        const first = models[0];
        ports.storage.setItem(lsModelKey, (first && typeof first === "object") ? String(toRec(first).id) : "");
      }
      if (mode === getMode()) refreshModels();
      return true;
    } catch (e) { return false; }
  }
  /**
   * One background refresh per mode per page. The picker paints from the local cache
   * synchronously and the network only refreshes it, so a slow `/api/models` never delays the
   * names. The policy lives beside the cache it protects: the chat UI only says "the list is on
   * screen", not how often that may hit the network.
   */
  const refreshKicked: { [mode: string]: number } = {};
  function kickModelRefresh(mode: string): void {
    if (refreshKicked[mode]) return;
    refreshKicked[mode] = 1;
    setTimeout(function () { autoFetchModelsForMode(mode); }, 0);
  }
  function ensureUsableModelBeforeSend(mode: string, model: unknown, customProvider: unknown): boolean {
    try {
      const au = ports.auth();
      const noToken = au && typeof au.getToken === "function" && !au.getToken();
      if (au && typeof au.getToken === "function" && noToken) {
        const cp = (customProvider && typeof customProvider === "object") ? toRec(customProvider) : {};
        if (cp.endpoint && cp.model) return true;
        ports.alertMsg(ports.tCopy({ key: "modelRouter.catalog.guestKey" }));
        return false;
      }
    } catch (e) { swallow("model-router.model-catalog", e); }
    const cp = (customProvider && typeof customProvider === "object") ? toRec(customProvider) : {};
    if (cp.endpoint && cp.model) return true;
    if (model && !isPlaceholderModel(model)) return true;
    setTimeout(function () { autoFetchModelsForMode(mode); }, 0);
    ports.alertMsg(ports.tCopy({ key: "modelRouter.catalog.placeholder" }));
    return false;
  }

  // providerId rides along only for an explicit preset choice: no registry, no selection, or a
  // custom endpoint means omit it and let the worker resolve the mode alias.
  function activeProviderIdPayload(): Record<string, unknown> {
    try {
      const pv = ports.providers();
      const pid = (pv && typeof pv.activePresetId === "function") ? pv.activePresetId() : null;
      return pid ? { providerId: pid } : {};
    } catch (e) { return {}; }
  }
  // Dead-model healing: when the upstream or the worker reports the model as unknown or as not
  // belonging to the active channel, the bubble gets a "pick another model" button that opens
  // settings and refreshes the channel list. Actionable worker errors arrive as {"error":...};
  // formatChatErrorBody unwraps that so the bubble shows the sentence, not the raw JSON.
  function formatChatErrorBody(t: unknown): string {
    const s = String(t || "");
    try {
      const d = JSON.parse(s);
      if (d && typeof d === "object") {
        const rec = toRec(d);
        if (typeof rec.error === "string" && rec.error) return rec.error;
      }
    } catch (e) { swallow("model-router.model-catalog", e); }
    return s.slice(0, 400);
  }
  function looksLikeInvalidModel(status: unknown, text: unknown): boolean {
    const t = String(text || "");
    const st = Number(status || 0);
    if (/不属于当前渠道/.test(t)) return true; // the worker's own channel-gate error
    if (st !== 400 && st !== 404 && st !== 422) return false;
    // Chinese wording: the worker's classification text, and Chinese upstream messages.
    if (/模型/.test(t) && /(不存在|已下线|下线|无效|未找到|已删除)/.test(t)) return true;
    // English wording: the upstream's own phrasing.
    return /\bmodel\b/i.test(t) && /(not\s+found|not\s+exist|does\s+not\s+exist|doesn'?t\s+exist|unknown|invalid|unsupported|decommission|deprecat)/i.test(t);
  }
  function attachModelReselectButton(aiRow: CatalogAiRow | null | undefined): void {
    try {
      const doc = ports.doc();
      const bubble = (aiRow && aiRow.bubble) ? aiRow.bubble : null;
      if (!doc || !bubble || bubble.querySelector(".model-reselect-btn")) return;
      const wrap = doc.createElement("div");
      wrap.style.cssText = "margin-top:6px;";
      const btn = doc.createElement("button");
      btn.type = "button"; btn.className = "smallbtn model-reselect-btn";
      btn.textContent = ports.tCopy({ key: "modelRouter.catalog.pickModel" });
      btn.addEventListener("click", async function () {
        try { ports.openSettingsCat("modelapi"); } catch (e) { swallow("model-router.model-catalog", e); }
        try {
          const pv = ports.providers();
          const key = (pv && typeof pv.effectiveKey === "function") ? pv.effectiveKey(getMode()) : null;
          if (key && typeof pv.fetchModels === "function") await pv.fetchModels(String(key));
        } catch (e) { swallow("model-router.model-catalog", e); }
        toast(ports.tCopy({ key: "modelRouter.catalog.refreshed" }), 3600);
      });
      wrap.appendChild(btn);
      const hint = doc.createElement("div");
      hint.style.cssText = "font-size:11px;color:var(--muted);margin-top:4px;";
      hint.textContent = ports.tCopy({ key: "modelRouter.catalog.mayBeRetired" });
      wrap.appendChild(hint);
      bubble.appendChild(doc.createElement("br"));
      bubble.appendChild(wrap);
    } catch (e) { swallow("model-router.model-catalog", e); }
  }

  return {
    isPlaceholderModel, modelPoolKey, normalizeModelList, getRuntimeModels, runtimeDefaultModel,
    autoFetchModelsForMode, kickModelRefresh, ensureUsableModelBeforeSend,
    // Cache read/write are part of the catalog's surface: one module owns the schema, so no
    // second reader can drift from the writer.
    parseModelCache, serializeModelCache, sanitizeCachedModels,
    activeProviderIdPayload, formatChatErrorBody, looksLikeInvalidModel, attachModelReselectButton,
  };
}
