// services/plugin/dsh-shims/credentials.mjs — our implementation of `@deepseek-ai/dsh-credentials`.
//
// A DSH plugin builds a reference with `credentialRef("DEEPSEEK_API_KEY")` and later asks
// `ctx.credentials.resolve(ref)` for the value. The reference is an opaque handle in DSH; here it is
// the identity function, exactly as the plugin's own standalone shim documents (`credentialRef`
// returns its argument), because the value lookup is the host service's job, not the reference's.
//
// `resolve` is intentionally NOT exported from this module: the plugin never calls a module-level
// resolve — it calls `ctx.credentials.resolve(...)`, which is a host service (see
// services/plugin/node-host.ts). Keeping them separate is what lets a plugin load without
// credentials configured and degrade to "balance unavailable" instead of failing to import.

export function credentialRef(ref) {
  return ref;
}
