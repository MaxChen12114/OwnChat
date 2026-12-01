/**
 * The manifest apply/boot flow: parse → normalize → kernel.apply, the "why did it fall back" reason
 * map, the kernel construction (with a loud failure of its own) and the boot subscription.
 *
 * Kernel semantics, one more time: applying a manifest forks ONE child scope and starts every provider
 * a enabled capability needs; applying a different manifest disposes that child first. Switching
 * profiles therefore only swaps the capability/provider set — it never touches the data path, the root
 * context or any captured port. Unknown capabilities, unknown profiles and malformed numbers degrade
 * (reported, never thrown): a server that grows a field ahead of the client must not stop the app from
 * booting.
 *
 * The root is `dbSvc.context` when the DbPort facade is up (that is what keeps `ctx.get("db")` stable
 * across host switches), otherwise a private context from the kernel host.
 * @module core/runtime-manifest/apply
 */
import { createCapabilityKernel, localRuntimeManifest, parseRuntimeManifest } from "../runtime-manifest";
import type { CapabilityKernel, KernelProvider, RuntimeManifest } from "../runtime-manifest";
import type { ManifestDeps } from "./deps";
import { fetchManifest } from "./net";
import { createManifestProviders } from "./providers";
import type { ManifestChange, ManifestCurrent, ManifestState } from "./state";

/** Fallback reason for the 401 case (the only one with a fixed sentence). */
const REASON_UNAUTHORIZED = "manifest 401：访问码无效或未配置，按 guest 启动";
const REASON_BAD_JSON = "/api/runtime 返回的不是 JSON，按本地 profile 启动";
const REASON_NETWORK = "/api/runtime 不可达，按本地 profile 启动";

export interface ManifestFlow {
  notify(change: ManifestChange): void;
  applyParsed(manifest: RuntimeManifest, source: string): ManifestCurrent;
  bootOnce(): Promise<ManifestCurrent>;
  start(): Promise<ManifestCurrent | null>;
}

/**
 * Build the flow over one state object.
 * @param deps Platform ports (fetch, storage, the db root, the kernel host, the fallback probe).
 * @param state The kernel/last-applied/subscriber state for this host.
 * @returns The four flow members the facade and the boot subscription call.
 */
export function createManifestFlow(deps: ManifestDeps, state: ManifestState): ManifestFlow {
  function notify(detail: ManifestChange): void {
    for (let i = 0; i < state.listeners.length; i++) {
      try {
        state.listeners[i](detail);
      } catch (e) {
        /* one observer must not stop the others */
      }
    }
    deps.dispatch("runtime-manifest", detail);
  }

  function withSource(manifest: RuntimeManifest, source: string): RuntimeManifest {
    return {
      version: 1,
      profile: manifest.profile,
      capabilities: manifest.capabilities,
      limits: manifest.limits,
      source: source,
      issues: manifest.issues,
    };
  }

  function applyParsed(manifest: RuntimeManifest, source: string): ManifestCurrent {
    const finalManifest = withSource(manifest, source);
    const kernel = state.kernel;
    // Unreachable through the facade (apply/boot both guard on the kernel); kept so a caller that
    // drives applyParsed after dispose gets the manifest back instead of a TypeError.
    if (!kernel) return { manifest: finalManifest, result: null };
    const result = kernel.apply(finalManifest);
    state.current = { manifest: finalManifest, result: result };
    notify({ manifest: finalManifest, result: result });
    return state.current;
  }

  /** The desktop shell answers `desktop` locally; every other page is `guest` (chat stays on). */
  function fallbackProfile(): "desktop" | "guest" {
    return deps.shellAvailable() ? "desktop" : "guest";
  }

  function reasonOf(outcome: { error?: string }): string {
    if (outcome.error === "unauthorized") return REASON_UNAUTHORIZED;
    if (outcome.error === "bad_json") return REASON_BAD_JSON;
    if (outcome.error === "network") return REASON_NETWORK;
    return "/api/runtime 失败（" + String(outcome.error) + "），按本地 profile 启动";
  }

  function bootOnce(): Promise<ManifestCurrent> {
    if (state.booting) return state.booting;
    state.booting = fetchManifest(deps)
      .then(function (out) {
        if (out && out.json) {
          const parsed = parseRuntimeManifest(out.json);
          return applyParsed(parsed.manifest, "worker");
        }
        const manifest = localRuntimeManifest(fallbackProfile(), reasonOf(out || {}));
        return applyParsed(manifest, "fallback");
      })
      .catch(function (e) {
        const manifest = localRuntimeManifest(fallbackProfile(), "manifest 应用失败：" + messageOf(e));
        return applyParsed(manifest, "fallback");
      })
      .then(function (value) {
        state.booting = null;
        return value;
      });
    return state.booting;
  }

  function start(): Promise<ManifestCurrent | null> {
    if (state.started) return bootOnce();
    const core = deps.runtimeCore();
    if (!core) {
      const issue = "runtime.js 未加载：capability kernel 不可用，按无 manifest 启动";
      const manifest = localRuntimeManifest("guest", issue);
      state.current = { manifest: manifest, result: null };
      notify({ manifest: manifest, result: null });
      return Promise.resolve(state.current);
    }
    const db = deps.db();
    const root = db && db.context ? db.context : core.createContext();
    const providers: KernelProvider[] = createManifestProviders(deps).concat(state.pendingProviders);
    state.pendingProviders = [];
    try {
      state.kernel = createCapabilityKernel({ context: root, providers: providers });
    } catch (e) {
      const failed = localRuntimeManifest("guest", "capability kernel 创建失败：" + messageOf(e));
      state.current = { manifest: failed, result: null };
      notify({ manifest: failed, result: null });
      state.started = true;
      return Promise.resolve(state.current);
    }
    state.started = true;
    return bootOnce();
  }

  return { notify, applyParsed, bootOnce, start };
}

/** `(e && e.message) || e` as a string. */
function messageOf(error: unknown): string {
  if (error && typeof error === "object") {
    const message = Reflect.get(error, "message");
    if (typeof message === "string" && message) return message;
  }
  return String(error);
}
