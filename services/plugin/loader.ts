/**
 * External plugin loader (MVP): discovery → trust gate → dynamic entry → runtime host lifecycle.
 *
 * What this file is NOT: a marketplace, a signature verifier, or a second permission model. It
 * consumes `core/trust-gate.ts` for admission and `core/runtime.ts` for lifecycle, so a plugin is
 * visible in the existing status panel and its PENDING reason is the kernel's own explanation.
 *
 * Package contract: `public/plugins/<id>/{manifest.json, plugin.json, entry.*}`; the generated
 * `public/plugins/index.json` is both the discovery list and the builtin-id whitelist. A package
 * missing from that index cannot pass the gate even if it sits on disk.
 *
 * Enablement is the only state this loader owns (`cfw_plugins_v1`); channels live in the existing
 * provider registry via services/plugin/channels.ts. Disabling a plugin disposes its scope,
 * the registration's disposer deletes the provider — one owner, one teardown.
 *
 * @module services/plugin/loader
 */

export interface PluginIssue {
  code: string;
  field: string;
  message: string;
}

export interface PluginVerdict {
  allow: boolean;
  errors: readonly PluginIssue[];
  warnings: readonly PluginIssue[];
}

/** The seven-field manifest, read back from index.json. */
export interface PluginManifest {
  id: string;
  version: string;
  entry: string;
  format: string;
  capabilities: readonly string[];
  slots: readonly string[];
  trust: string;
}

export interface PluginChannel {
  id: string;
  name: string;
  endpoint: string;
  protocol: string;
  model: string;
  models: readonly unknown[];
  supportsThinking: boolean;
  thinkingStyle: string;
  needsReasoningHistory: boolean;
}

export interface PluginMeta {
  id: string;
  name: string;
  description?: string;
  homepage?: string;
  defaultEnabled?: boolean;
  channel?: PluginChannel;
}

export interface HostHandleLike {
  status: string;
  missing?: readonly string[];
  error?: unknown;
}

export interface HostContextLike {
  has(name: string): boolean;
  provide(name: string, value: unknown): void;
  get?(name: string): unknown;
}

export interface RuntimeHostLike {
  define(name: string, mod: PluginModuleLike): unknown;
  start(name: string, config?: unknown): HostHandleLike | null;
  unmount(name: string, reason?: string): boolean;
  root(): HostContextLike | null;
  ensureDefaults(ctx?: HostContextLike | null): HostContextLike;
}

export interface PluginModuleLike {
  name?: string;
  inject?: readonly string[];
  apply(ctx: HostContextLike, config?: unknown): (() => void) | void;
}

export interface ChannelsServiceLike {
  v: 1;
  register(pluginId: string, channel: PluginChannel): () => void;
  status(pluginId: string, channel: PluginChannel): unknown;
}

export interface PluginLoaderPorts {
  fetchJson(url: string): Promise<unknown>;
  gate(manifest: PluginManifest, builtinIds: readonly string[]): PluginVerdict;
  host: RuntimeHostLike;
  channels: ChannelsServiceLike;
  storage: { getItem(key: string): string | null; setItem(key: string, value: string): void };
  loadEntry(url: string, format: string, id: string): Promise<unknown>;
}

export type PluginState = "disabled" | "rejected" | "active" | "pending" | "error";

export interface PluginView {
  id: string;
  name: string;
  description: string;
  homepage: string;
  version: string;
  trust: string;
  state: PluginState;
  enabled: boolean;
  error: string;
  issues: readonly PluginIssue[];
  channel: PluginChannel | null;
}

export interface PluginLoaderStatus {
  v: 1;
  ready: boolean;
  lastError: string;
  plugins: readonly PluginView[];
}

export interface PluginLoader {
  v: 1;
  boot(): Promise<PluginLoaderStatus>;
  ready(): Promise<PluginLoaderStatus>;
  reload(): Promise<PluginLoaderStatus>;
  list(): PluginView[];
  status(): PluginLoaderStatus;
  enable(id: string): Promise<PluginView | null>;
  disable(id: string): boolean;
  onChange(fn: (status: PluginLoaderStatus) => void): () => void;
}

interface PluginRecord {
  manifest: PluginManifest;
  meta: PluginMeta | null;
  verdict: PluginVerdict | null;
  state: PluginState;
  error: string;
  handle: HostHandleLike | null;
}

const STORE_KEY = "cfw_plugins_v1";

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

function str(v: unknown): string {
  return typeof v === "string" ? v : "";
}

function issueText(issues: readonly PluginIssue[]): string {
  if (!issues.length) return "";
  const first = issues[0];
  return first.code + "@" + first.field + " " + first.message;
}

/** Error text without an `as` assertion: the ratchet treats casts as escapes, not as style. */
function errText(e: unknown): string {
  if (e instanceof Error) return e.message;
  return String(e);
}

/** Runtime mirror of the build-time channel validation. Unknown fields are dropped, never passed on. */
export function normalizeChannel(raw: unknown): PluginChannel | null {
  if (!isRecord(raw)) return null;
  const id = str(raw.id).trim();
  const name = str(raw.name).trim();
  const endpoint = str(raw.endpoint).trim();
  if (!id || !name || !/^https?:\/\//i.test(endpoint)) return null;
  if (raw.protocol !== undefined && raw.protocol !== "openai") return null;
  const forbidden = ["headers", "userAgent", "session", "fingerprint", "bypass"];
  for (let i = 0; i < forbidden.length; i++) if (raw[forbidden[i]] !== undefined) return null;
  return {
    id: id,
    name: name,
    endpoint: endpoint,
    protocol: "openai",
    model: str(raw.model).trim(),
    models: Array.isArray(raw.models) ? raw.models.slice() : [],
    supportsThinking: raw.supportsThinking === true,
    thinkingStyle: str(raw.thinkingStyle) || "none",
    needsReasoningHistory: raw.needsReasoningHistory === true,
  };
}

function normalizeMeta(raw: unknown, id: string): PluginMeta | null {
  if (!isRecord(raw) || raw.id !== id) return null;
  const name = str(raw.name).trim();
  if (!name) return null;
  const meta: PluginMeta = { id: id, name: name };
  if (typeof raw.description === "string") meta.description = raw.description;
  if (typeof raw.homepage === "string") meta.homepage = raw.homepage;
  if (typeof raw.defaultEnabled === "boolean") meta.defaultEnabled = raw.defaultEnabled;
  const channel = normalizeChannel(raw.channel);
  if (channel) meta.channel = channel;
  return meta;
}

function normalizeEntry(exp: unknown, id: string, hasChannel: boolean): PluginModuleLike {
  const mod = isRecord(exp) && exp.default !== undefined ? exp.default : exp;
  if (isRecord(mod) && typeof mod.apply === "function") {
    const inject = Array.isArray(mod.inject) ? mod.inject.filter((x): x is string => typeof x === "string") : (hasChannel ? ["channels"] : []);
    const apply = mod.apply;
    return {
      name: str(mod.name) || id,
      inject: inject,
      apply: function (ctx, config) { return apply.call(mod, ctx, config); },
    };
  }
  if (typeof mod === "function") {
    const apply = mod;
    return {
      name: id,
      inject: hasChannel ? ["channels"] : [],
      apply: function (ctx, config) { return apply.call(null, ctx, config); },
    };
  }
  throw new Error("plugin " + id + ": 入口没有导出 apply（或 default.apply）");
}

export function createPluginLoader(ports: PluginLoaderPorts): PluginLoader {
  const records: Record<string, PluginRecord> = {};
  const listeners: Array<(status: PluginLoaderStatus) => void> = [];
  let bootPromise: Promise<void> | null = null;
  let lastError = "";
  let ready = false;

  function readEnabled(): Record<string, boolean> {
    try {
      const parsed = JSON.parse(ports.storage.getItem(STORE_KEY) || "null");
      if (isRecord(parsed) && isRecord(parsed.enabled)) {
        const out: Record<string, boolean> = {};
        for (const key of Object.keys(parsed.enabled)) out[key] = parsed.enabled[key] === true;
        return out;
      }
    } catch (e) { /* a corrupt switch file must not block discovery */ }
    return {};
  }

  function writeEnabled(map: Record<string, boolean>): void {
    try {
      ports.storage.setItem(STORE_KEY, JSON.stringify({ v: 1, enabled: map }));
    } catch (e) { /* private mode / quota: enablement stays in-memory for this page */ }
  }

  function view(rec: PluginRecord, enabled: boolean): PluginView {
    const meta = rec.meta;
    return {
      id: rec.manifest.id,
      name: meta ? meta.name : rec.manifest.id,
      description: meta && meta.description ? meta.description : "",
      homepage: meta && meta.homepage ? meta.homepage : "",
      version: rec.manifest.version,
      trust: rec.manifest.trust,
      state: rec.state,
      enabled: enabled,
      error: rec.error,
      issues: rec.verdict ? rec.verdict.errors : [],
      channel: meta && meta.channel ? meta.channel : null,
    };
  }

  function list(): PluginView[] {
    const enabled = readEnabled();
    return Object.keys(records).sort().map((id) => view(records[id], enabled[id] === true));
  }

  function status(): PluginLoaderStatus {
    return { v: 1, ready: ready, lastError: lastError, plugins: list() };
  }

  function emit(): void {
    const snap = status();
    for (const fn of listeners.slice()) {
      try { fn(snap); } catch (e) { /* a broken listener must not stop the others */ }
    }
  }

  function setState(rec: PluginRecord, state: PluginState, error: string): void {
    rec.state = state;
    rec.error = error;
  }

  function channelService(): void {
    const ctx = ports.host.ensureDefaults(ports.host.root());
    if (ctx && !ctx.has("channels")) ctx.provide("channels", ports.channels);
  }

  async function startOne(id: string, persist: boolean): Promise<PluginRecord | null> {
    const rec = records[id];
    if (!rec) return null;
    if (!rec.verdict || !rec.verdict.allow) {
      setState(rec, "rejected", rec.error || "信任闸拒绝");
      emit();
      return rec;
    }
    if (rec.handle && (rec.handle.status === "active" || rec.handle.status === "pending")) return rec;
    try {
      channelService();
    } catch (e) {
      setState(rec, "error", "channels 服务接线失败：" + errText(e));
      emit();
      return rec;
    }
    const manifest = rec.manifest;
    const url = "/plugins/" + id + "/" + manifest.entry + "?v=" + encodeURIComponent(manifest.version);
    let exp: unknown;
    try {
      exp = await ports.loadEntry(url, manifest.format, id);
    } catch (e) {
      setState(rec, "error", "入口加载失败：" + errText(e));
      if (persist) { const m = readEnabled(); m[id] = false; writeEnabled(m); }
      emit();
      return rec;
    }
    let mod: PluginModuleLike;
    try {
      mod = normalizeEntry(exp, id, !!(rec.meta && rec.meta.channel));
    } catch (e) {
      setState(rec, "error", errText(e));
      emit();
      return rec;
    }
    try {
      ports.host.define(id, mod);
      const handle = ports.host.start(id, { pluginId: id, channel: rec.meta ? rec.meta.channel : null, meta: rec.meta });
      rec.handle = handle;
      if (!handle) {
        setState(rec, "error", "运行时宿主没有返回句柄");
      } else if (handle.status === "pending") {
        const missing = handle.missing && handle.missing.length ? handle.missing.join(", ") : "未知依赖";
        setState(rec, "pending", "等待依赖：" + missing);
      } else if (handle.status === "error") {
        setState(rec, "error", "apply 失败：" + (handle.error ? errText(handle.error) : "unknown"));
      } else {
        setState(rec, "active", "");
        if (persist) { const m = readEnabled(); m[id] = true; writeEnabled(m); }
      }
    } catch (e) {
      setState(rec, "error", "挂载失败：" + errText(e));
    }
    emit();
    return rec;
  }

  function stopOne(id: string, persist: boolean): boolean {
    const rec = records[id];
    if (!rec) return false;
    try { ports.host.unmount(id, "plugin-disabled"); } catch (e) { /* teardown is best-effort */ }
    rec.handle = null;
    setState(rec, "disabled", "");
    if (persist) { const m = readEnabled(); m[id] = false; writeEnabled(m); }
    emit();
    return true;
  }

  async function discover(): Promise<void> {
    lastError = "";
    let index: unknown;
    try {
      index = await ports.fetchJson("/plugins/index.json");
    } catch (e) {
      lastError = "插件索引加载失败：" + errText(e);
      emit();
      return;
    }
    if (!isRecord(index) || index.v !== 1 || !Array.isArray(index.plugins)) {
      lastError = "插件索引格式非法（需要 {v:1, plugins:[]}）";
      emit();
      return;
    }
    const entries: PluginManifest[] = [];
    const seen: Record<string, boolean> = {};
    for (const raw of index.plugins) {
      if (!isRecord(raw)) continue;
      const id = str(raw.id);
      if (!id || seen[id]) continue;
      seen[id] = true;
      entries.push({
        id: id,
        version: str(raw.version),
        entry: str(raw.entry),
        format: str(raw.format),
        capabilities: Array.isArray(raw.capabilities) ? raw.capabilities.filter((x): x is string => typeof x === "string") : [],
        slots: Array.isArray(raw.slots) ? raw.slots.filter((x): x is string => typeof x === "string") : [],
        trust: str(raw.trust),
      });
    }
    const builtinIds = entries.map((e) => e.id);
    for (const manifest of entries) {
      let verdict: PluginVerdict;
      try {
        verdict = ports.gate(manifest, builtinIds);
      } catch (e) {
        verdict = { allow: false, errors: [{ code: "GATE_ERROR", field: "manifest", message: errText(e) }], warnings: [] };
      }
      const rec: PluginRecord = {
        manifest: manifest,
        meta: null,
        verdict: verdict,
        state: verdict.allow ? "disabled" : "rejected",
        error: verdict.allow ? "" : issueText(verdict.errors) || "信任闸拒绝",
        handle: null,
      };
      if (verdict.allow) {
        try {
          const metaRaw = await ports.fetchJson("/plugins/" + manifest.id + "/plugin.json?v=" + encodeURIComponent(manifest.version));
          const meta = normalizeMeta(metaRaw, manifest.id);
          if (!meta) {
            setState(rec, "error", "plugin.json 缺失或 id 与包名不一致");
          } else {
            rec.meta = meta;
          }
        } catch (e) {
          setState(rec, "error", "plugin.json 加载失败：" + errText(e));
        }
      }
      records[manifest.id] = rec;
    }
    emit();
  }

  async function startEnabled(): Promise<void> {
    const enabled = readEnabled();
    for (const id of Object.keys(records)) {
      const rec = records[id];
      if (!rec.verdict || !rec.verdict.allow || !rec.meta) continue;
      const want = enabled[id] === true || (enabled[id] === undefined && rec.meta.defaultEnabled === true);
      if (want) await startOne(id, false);
    }
  }

  async function boot(): Promise<PluginLoaderStatus> {
    if (!bootPromise) {
      bootPromise = (async () => {
        await discover();
        await startEnabled();
        ready = true;
        emit();
      })();
    }
    // Every caller gets the *current* snapshot, not the one captured when the first boot finished.
    // The plugin manager subscribes after boot and would otherwise render a stale "disabled" state
    // while the channel is already installed.
    await bootPromise;
    return status();
  }

  async function reload(): Promise<PluginLoaderStatus> {
    for (const id of Object.keys(records)) {
      if (records[id].handle) {
        try { ports.host.unmount(id, "plugin-reload"); } catch (e) { /* best-effort */ }
      }
    }
    for (const id of Object.keys(records)) delete records[id];
    bootPromise = null;
    ready = false;
    return boot();
  }

  async function enable(id: string): Promise<PluginView | null> {
    await boot();
    const rec = await startOne(id, true);
    return rec ? view(rec, true) : null;
  }

  function disable(id: string): boolean {
    return stopOne(id, true);
  }

  return {
    v: 1,
    boot: boot,
    ready: boot,
    reload: reload,
    list: list,
    status: status,
    enable: enable,
    disable: disable,
    onChange: function (fn) {
      listeners.push(fn);
      return function () {
        const at = listeners.indexOf(fn);
        if (at >= 0) listeners.splice(at, 1);
      };
    },
  };
}
