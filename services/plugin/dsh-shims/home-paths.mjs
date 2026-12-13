// services/plugin/dsh-shims/home-paths.mjs — our implementation of `@deepseek-ai/dsh-home-paths`.
//
// WHY THIS FILE IS A REAL PACKAGE AND NOT A TEST HOOK
//
// A DSH plugin imports `resolveDshHome` to decide where its data lives, and the DSH host provides
// that module. We are the host, so we provide it too — under the same specifier, resolved by Node's
// ordinary node_modules walk (the host materializes `plugins/node_modules/@deepseek-ai/*` at boot).
// That is why no loader hook or import map is involved: `plugins/dsh-pet/lib/index.js` looks up
// `node_modules`, Node walks up to `plugins/node_modules`, and finds us.
//
// THE ONE SEMANTIC DECISION
//
// DSH resolves to `$DSH_HOME` (default `~/.dsh`). We deliberately resolve to OUR data dir instead:
// a plugin's files belong to the install that mounted it, they must survive an app update the same
// way ownchat.db does, and a desktop app that starts writing to `~/.dsh` would be scribbling in a
// directory it does not own (and that a real DSH install may be using for its own state).
//
// `OWNCHAT_DSH_HOME` overrides it for a packager that wants a different layout, and `DSH_HOME` is
// honoured when the operator explicitly sets it — an explicit env var outranks our default.

import path from "node:path";

export function resolveDshHome() {
  const explicit = process.env.OWNCHAT_DSH_HOME || process.env.DSH_HOME;
  if (typeof explicit === "string" && explicit.trim() !== "") return explicit;
  // server/local.mjs sets this before booting the plugin host, and it is the same DATA_DIR that owns
  // ownchat.db. The fallback keeps the shim usable outside the host (a test, a script).
  const dataDir = process.env.OWNCHAT_DATA_DIR;
  if (typeof dataDir === "string" && dataDir.trim() !== "") return path.join(dataDir, "plugin-data");
  return path.join(process.cwd(), ".local-data", "plugin-data");
}
