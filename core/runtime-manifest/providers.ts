/**
 * The web provider set the manifest kernel starts: transport, secret, storage and (when the DbPort
 * facade exists) db.
 *
 * Why plain objects with `apply`: they are mounted through the runtime kernel's `inject`, exactly like
 * a plugin, and each one publishes its port with `ctx.provide`. The kernel owns the scope; this file
 * owns the IO. T4-B's native host can register further providers through
 * `runtimeManifest.registerProvider()` before boot without editing this file.
 *
 * The secrets adapter reads the same three keys core/capability.ts owns. The mapping lives here
 * because this is the IO boundary; capability.ts stays the one place that says what a token is.
 * @module core/runtime-manifest/providers
 */
import type { KernelProvider } from "../runtime-manifest";
import type { ManifestDeps } from "./deps";

const SECRET_KEYS: Record<string, readonly string[]> = {
  unlock: ["cfw_unlock_token_v1"],
  pcBridge: ["cfw_pc_bridge_token_v1", "cfw_auth_token_v1"],
  localExec: ["cfw_local_exec_token"],
};

/** The request bag as plain data; a non-object request reads as an empty bag. */
function bagOf(value: unknown): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) out[keys[i]] = Reflect.get(value, keys[i]);
  }
  return out;
}

/** Headers as a fresh string map; the transport port promises `Record<string, string>`. */
function headerMapOf(value: unknown): Record<string, string> {
  const out: Record<string, string> = {};
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    for (let i = 0; i < keys.length; i++) out[keys[i]] = String(Reflect.get(value, keys[i]));
  }
  return out;
}

/**
 * Build the provider list for this page.
 * @param deps Platform ports (fetch, the three storage keys, the DbPort facade).
 * @returns The provider modules in mount order; `db` is present only when its facade exists.
 */
export function createManifestProviders(deps: ManifestDeps): KernelProvider[] {
  function readStorage(key: string): string {
    const value = deps.storageGet(key);
    return value == null ? "" : String(value);
  }

  function makeTransportProvider(): KernelProvider {
    return {
      name: "transport",
      apply(ctx) {
        ctx.provide("transport", {
          send(req: unknown) {
            const bag = bagOf(req);
            const method = bag["method"];
            const init: { method: string; headers: Record<string, string>; cache: RequestCache; body?: string } = {
              method: typeof method === "string" && method ? method : "GET",
              headers: headerMapOf(bag["headers"]),
              cache: "no-store",
            };
            if (bag["body"] != null) init.body = String(bag["body"]);
            return deps.fetch(String(bag["url"]), init).then(function (res) {
              return {
                ok: !!res.ok,
                status: res.status,
                text: function () {
                  return res.text();
                },
              };
            });
          },
        });
      },
    };
  }

  function makeSecretProvider(): KernelProvider {
    return {
      name: "secret",
      apply(ctx) {
        function readSecret(id: unknown): string {
          const keys = SECRET_KEYS[String(id)];
          if (!keys) return "";
          for (let i = 0; i < keys.length; i++) {
            const value = readStorage(keys[i]);
            if (value) return value;
          }
          return "";
        }
        ctx.provide("secret", {
          get: readSecret,
          has(id: unknown) {
            return !!readSecret(id);
          },
        });
      },
    };
  }

  function makeStorageProvider(): KernelProvider {
    return {
      name: "storage",
      apply(ctx) {
        ctx.provide("storage", {
          get(key: string) {
            return deps.storageGet(key);
          },
          set(key: string, value: unknown) {
            deps.storageSet(key, String(value));
          },
          remove(key: string) {
            deps.storageRemove(key);
          },
        });
      },
    };
  }

  function makeDbProvider(): KernelProvider {
    return {
      name: "db",
      apply(ctx) {
        const svc = deps.db();
        if (!svc || !svc.context || typeof svc.context.get !== "function") throw new Error("dbSvc 未加载");
        // Select the concrete adapter now (first get()), but hand the stable forwarding port to
        // consumers: switching hosts later must not invalidate a captured reference.
        svc.get();
        const port = svc.context.get("db");
        if (!port) throw new Error("db 服务未提供");
        ctx.provide("db", port);
      },
    };
  }

  const list: KernelProvider[] = [makeTransportProvider(), makeSecretProvider(), makeStorageProvider()];
  if (deps.db()) list.push(makeDbProvider());
  return list;
}
