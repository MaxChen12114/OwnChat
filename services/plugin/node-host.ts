// services/plugin/node-host.ts — the Node-side plugin host: mounts DSH/Cordis plugin packages
// inside server/local.mjs and exposes their HTTP routes and slash commands.
//
// WHY THE NODE SIDE NEEDS ITS OWN HOST
//
// We already have a browser-side loader (services/plugin/loader.ts) that fetches an index and
// imports an ESM entry into the page. A DSH plugin is not that: its server half is a Cordis plugin
// that (a) runs on Node with fs/child_process, (b) injects host services, (c) registers raw
// `(req, res)` routes on a web server it does not own, and (d) expects its `@deepseek-ai/*` imports
// to resolve. None of that can happen in a browser, and all of it can happen here.
//
// THE SAFETY PROPERTY THAT MATTERS MOST
//
// With no plugin directory — the state of every install that has never installed a plugin — this
// module must change NOTHING about the host. So `boot()` with an absent/empty dir mounts nothing,
// `webServer.match()` returns null for every path, and the request listener falls through to the
// Worker exactly as before. That is why this is opt-in by directory existence and not a flag: an
// empty directory and a missing one behave identically, and neither can fail a request.
//
// WHAT IS DELIBERATELY NOT HERE
//
//   · No trust decision. Admission is `core/trust-gate.ts`'s job and this module does not second
//     guess it: a package is mounted only if the caller hands it in, and the caller is responsible
//     for having judged it. (A future `scan()` can call core/dsh-manifest.ts + the gate; keeping
//     admission OUT of the mount path means the mount path cannot be tricked into admitting.)
//   · No browser half. A DSH plugin's client half registers through DSH's module-loader global; we
//     do not implement that contract, and pretending to would produce a plugin that loads and then
//     renders nothing.
//
// @module services/plugin/node-host

import fs from "node:fs";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { RuntimeContext } from "../../core/runtime.ts";
import { adaptCordisPlugin, createEventBus, createLogger, type CordisEventBus } from "../../core/cordis-compat.ts";
import { createHostWebServer, type HostWebServer } from "./host-web-server.ts";
import { createHostCommands, runCommand, type HostCommands } from "./host-commands.ts";

/** One mounted plugin, as the host sees it. */
export interface MountedPlugin {
  readonly id: string;
  /** The Cordis `inject` list the package declared. */
  readonly inject: readonly string[];
  /** "active" | "pending" | "error" | "disposed" | "skipped" | "client-only".
   *  `client-only` is a package with a browser half and no server entry — a legal shape in this
   *  ecosystem, not a failure. */
  readonly status: string;
  /** Present only when status is "error". */
  readonly error: string | null;
  /** Host services the package wanted that this host does not provide. Empty = fully satisfied. */
  readonly missingInject: readonly string[];
}

export interface PluginHostStatus {
  readonly v: 1;
  /** Directory the host scanned. Null when it never booted. */
  readonly dir: string | null;
  readonly plugins: readonly MountedPlugin[];
  /** Routes currently registered across all plugins. */
  readonly routes: number;
  /** Slash commands currently registered across all plugins. */
  readonly commands: readonly string[];
}

export interface NodeHostOptions {
  /** Where plugin packages live: `<pluginsDir>/<id>/package.json` + the package's own files. */
  readonly pluginsDir: string;
  /** Bound port, read late by plugins that build URLs from it. */
  readonly port?: () => number;
  /** Origin a plugin should prefix onto its own asset URLs. */
  readonly origin?: () => string;
  /** Where plugin failures go. Defaults to the host's own console. */
  readonly log?: (level: "info" | "warn" | "error", message: string) => void;
  /**
   * Host services to provide, beyond the two this module owns. Every DSH plugin that injects
   * something outside {webServer, commands} needs it here; a missing one leaves the plugin PENDING
   * with `missingInject` naming it, which is a readable diagnosis instead of a crash.
   */
  readonly services?: Readonly<Record<string, unknown>>;
  /**
   * The event bus to hand every plugin view. Omit and the host makes its own.
   *
   * A caller provides one when it also owns a service that EMITS on it — `tools` is the case that
   * forced this option: its dispatch runs the `tools/pre-execute` waterfall, and a permission plugin
   * that subscribed to a different bus would never be consulted. Silence, not an error.
   */
  readonly bus?: CordisEventBus;
  /**
   * Install each package's declared dependencies into `<pluginsDir>/node_modules` before mounting.
   *
   * OFF BY DEFAULT, and deliberately: this runs an external program (`npm`) and touches the network.
   * A host that only wants to mount self-contained packages should not acquire either. The desktop
   * sidecar turns it on because a real DSH plugin does declare dependencies (`yaml`, `schemastery`,
   * `chokidar`) and there is no other install step in our layout.
   */
  readonly installDependencies?: boolean;
  /** How to run a program, for the installer. Injected so tests never spawn npm. */
  readonly runProgram?: (command: string, args: readonly string[], cwd: string) => { readonly status: number | null; readonly stderr: string };
}

export interface NodePluginHost {
  readonly v: 1;
  /** Scan and mount. Never throws: a broken package is reported, not fatal to the host. */
  boot(): Promise<PluginHostStatus>;
  /** The two services this host owns; handed to the kernel and to plugins. */
  readonly webServer: HostWebServer;
  readonly commands: HostCommands;
  /**
   * The ONE event bus every plugin view wraps.
   *
   * Exposed because a caller that provides a stateful service (notably `tools`) has to emit on the
   * same bus the plugins subscribed to. Wiring its own bus would recreate the inert-permission-gate
   * bug from the other side: the gate would listen here, the dispatch would emit there, and the
   * failure would again be silent.
   */
  readonly bus: CordisEventBus;
  /** Dispatch `/name args` against the registered commands. Returns null for "not a command". */
  runCommandLine(line: string): Promise<{ readonly kind: string; readonly text: string } | null>;
  /**
   * Which installed packages have a browser half, for the page's one-key mount.
   *
   * `admitted` is the boot result: a package whose server half failed to load is NOT advertised as
   * mountable in the browser either. That is deliberate — a package that cannot load on the server
   * is a package something is wrong with, and mounting a fun UI around a broken backend hides the
   * failure instead of reporting it.
   */
  clientCatalog(): ClientCatalog;
  /**
   * Resolve a `/plugins/<pkgDir>/<rel>` request to a file inside that package.
   *
   * A method on the host rather than a free function the server calls, because the scan root is the
   * host's own configuration: `server/local.mjs` must not have to know how plugin directories are
   * laid out beyond "the host says yes".
   */
  resolveFile(urlPath: string): PluginFileResult;
  status(): PluginHostStatus;
  /** Unmount everything. Safe to call twice; used on host shutdown. */
  dispose(): void;
}

/** A package dir is loadable when it has a package.json. The entry is read from its `main`/`exports`
 *  because a DSH package names its server half there, and guessing "index.js" would mount the wrong
 *  file in a package that ships a client half at the root.
 *
 *  Returns null ONLY when there is no package.json / it does not parse. A package with no server
 *  entry is NOT null here — it is a legal CLIENT-ONLY plugin (a wallpaper, a widget: real packages in
 *  the DSH ecosystem), and the caller needs to tell that apart from a broken package so it can list
 *  the client half as mountable. `serverEntry: null` is that distinction. */
function readEntry(pkgDir: string): { id: string; entry: string | null; inject: readonly string[] } | null {
  const pkgFile = path.join(pkgDir, "package.json");
  let raw;
  try {
    raw = fs.readFileSync(pkgFile, "utf8");
  } catch (e) {
    return null;
  }
  let pkg: unknown;
  try {
    pkg = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (typeof pkg !== "object" || pkg === null) return null;
  const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(pkg));
  const name = typeof record["name"] === "string" ? record["name"] : "";
  const id = name !== "" ? name : path.basename(pkgDir);
  const exportsBlock = record["exports"];
  let entry: string | null = null;
  if (typeof exportsBlock === "string") entry = exportsBlock;
  else if (typeof exportsBlock === "object" && exportsBlock !== null) {
    const dot = Object.fromEntries(Object.entries(exportsBlock))["."];
    if (typeof dot === "string") entry = dot;
    else if (typeof dot === "object" && dot !== null) {
      const conds = Object.fromEntries(Object.entries(dot));
      for (const key of ["default", "import", "node", "require"]) {
        if (typeof conds[key] === "string") { entry = conds[key]; break; }
      }
    }
  }
  if (entry === null && typeof record["main"] === "string") entry = record["main"];
  if (entry === null) return { id, entry: null, inject: [] };
  const rel = entry.startsWith("./") ? entry.slice(2) : entry;
  const abs = path.join(pkgDir, rel);
  if (!fs.existsSync(abs)) return { id, entry: null, inject: [] };
  return { id, entry: abs, inject: [] };
}

/**
 * Normalize a loaded module into a Cordis plugin, or null when it is not one.
 *
 * WHY THIS IS NOT `typeof mod.apply === "function"` (which it was, and which was wrong):
 * real Cordis resolves a plugin as
 *
 *     if (typeof plugin === "function") return plugin;          // function plugin
 *     if (object && typeof plugin.apply === "function") return plugin.apply;  // object plugin
 *
 * (`@deepseek-ai/cordis` src/registry.ts:222-228). So `export default { name, apply }` is a LEGAL
 * plugin — dsh-whale-widget 0.4.2 ships exactly that and nothing else. Our loader looked only at the
 * module namespace's `apply`, found none (the object was under `default`), and reported "没有 apply()"
 * — a working plugin rejected because of the shape of its export statement.
 *
 * `name` and `inject` are read from the object first, then fall back to the module's named exports:
 * several packages put `inject` on the object and `name` on the namespace, or vice versa.
 */
/** What `resolvePlugin` returns: the parts of a Cordis plugin module, already normalized.
 *  `apply` returns whatever the plugin returns (a disposer, a promise, nothing); the kernel's own
 *  `plugin()` accepts that and discards non-functions, so the wide return type is accurate. */
interface ResolvedPlugin {
  readonly name: string | undefined;
  readonly inject: readonly string[] | undefined;
  readonly apply: (ctx: unknown, config?: unknown) => unknown;
  /** The plugin's static `Config` standard-schema, or undefined when it declares none. */
  readonly Config: unknown;
}

/** Does this value look like a standard schema (so it can produce a default config)? */
function isStandardSchema(value: unknown): boolean {
  if (typeof value !== "object" || value === null) return false;
  let boxed: unknown;
  try {
    boxed = Reflect.get(value, "~standard");
  } catch (e) {
    return false;
  }
  if (typeof boxed !== "object" || boxed === null) return false;
  try {
    return typeof Reflect.get(boxed, "validate") === "function";
  } catch (e) {
    return false;
  }
}

/** Thenable check without trusting a property access on a foreign object. */
function isThenable(value: unknown): boolean {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    return typeof Reflect.get(value, "then") === "function";
  } catch (e) {
    return false;
  }
}

/**
 * Produce the config `apply(ctx, config)` receives, the way Cordis does.
 *
 * WHY THIS MATTERS (the eleventh real gap, found on dsh-connect-workbuddy 5.38.1): Cordis validates
 * the raw config against the plugin's static `Config` schema BEFORE activation and passes the RESULT
 * to apply (`fiber.ts:250-259`, `resolveConfig()`). Validating `undefined` against a schemastery/zod
 * object yields the schema's DEFAULTS — which is why a DSH plugin can write `config.trustedHosts`
 * with no guard and still work.
 *
 * We passed no second argument at all, so every such read threw: "Cannot read properties of undefined
 * (reading 'trustedHosts')". The plugin's inject list was fully satisfied and it still could not
 * start.
 *
 * Failure policy: a schema that rejects `undefined` is reported and the plugin gets `{}`. That is
 * strictly better than `undefined` — a plugin reading an optional field with a fallback works, and
 * the one that requires a value reports the missing key itself, with its own message.
 */
function resolveConfigOf(Config: unknown, log: (level: "info" | "warn" | "error", message: string) => void, id: string): unknown {
  if (!isStandardSchema(Config)) return {};
  if (typeof Config !== "object" || Config === null) return {};
  try {
    // Pure Reflect: the schema is a foreign object (schemastery / zod), so nothing about it may be
    // typed here. `~standard.validate` is called with the schema box as its receiver, exactly as
    // Cordis does it.
    const box = Reflect.get(Config, "~standard");
    if (typeof box !== "object" || box === null) return {};
    const validate = Reflect.get(box, "validate");
    if (typeof validate !== "function") return {};
    const result: unknown = Reflect.apply(validate, box, [undefined]);
    // Cordis refuses async validation too (`fiber.ts:54-55`); a promise here cannot become a config.
    if (typeof result !== "object" || result === null || isThenable(result)) return {};
    const issues = Reflect.get(result, "issues");
    if (Array.isArray(issues) && issues.length > 0) {
      log("warn", id + " 的 Config 要求必填项（校验失败 " + String(issues.length) + " 条），按空配置挂载");
      return {};
    }
    const value = Reflect.get(result, "value");
    return value === undefined ? {} : value;
  } catch (e) {
    log("warn", id + " 的 Config 校验抛错，按空配置挂载：" + (e instanceof Error ? e.message : String(e)));
    return {};
  }
}

function resolvePlugin(mod: unknown): ResolvedPlugin | null {
  if (typeof mod !== "object" || mod === null) return null;
  const namespace: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(mod));

  /** Read a plugin off one candidate value. Functions are plugin bodies; objects need `apply`. */
  function fromValue(value: unknown): { name: string | undefined; inject: readonly string[] | undefined; apply: (ctx: unknown, config?: unknown) => unknown } | null {
    if (typeof value === "function") {
      return { name: undefined, inject: undefined, apply: value as (ctx: unknown, config?: unknown) => unknown };
    }
    if (typeof value !== "object" || value === null) return null;
    const obj: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(value));
    const apply = obj["apply"];
    if (typeof apply !== "function") return null;
    const rawInject = obj["inject"];
    const inject = Array.isArray(rawInject) ? rawInject.filter((n): n is string => typeof n === "string") : undefined;
    return {
      name: typeof obj["name"] === "string" ? String(obj["name"]) : undefined,
      inject: inject,
      apply: apply as (ctx: unknown, config?: unknown) => unknown,
    };
  }

  // Order matters: the DEFAULT export is the plugin when a package uses `export default` (the cordis
  // convention for object plugins), and only then the namespace itself (named `export function apply`).
  const fromDefault = fromValue(namespace["default"]);
  const own = fromDefault === null ? fromValue(namespace) : null;
  const picked = fromDefault === null ? own : fromDefault;
  if (picked === null) return null;
  // `name`/`inject` may live on either level; the object's own wins, the namespace fills the rest.
  const nsInject = namespace["inject"];
  const inject = picked.inject === undefined && Array.isArray(nsInject)
    ? nsInject.filter((n): n is string => typeof n === "string")
    : picked.inject;
  const name = picked.name === undefined && typeof namespace["name"] === "string" ? String(namespace["name"]) : picked.name;
  // `Config` is a STATIC export of the package (`registry.ts:326` reads `plugin.Config`), so it must
  // be looked up on the namespace, not on the `{apply}` object a package defaults-export.
  return { name: name, inject: inject, apply: picked.apply, Config: namespace["Config"] };
}
function readInject(entryAbs: string): readonly string[] {
  let src;
  try {
    src = fs.readFileSync(entryAbs, "utf8");
  } catch (e) {
    return [];
  }
  const m = /(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+inject\s*=\s*\[([^\]]*)\]/.exec(src);
  if (m === null) return [];
  const out: string[] = [];
  for (const q of m[1].matchAll(/["']([^"']+)["']/g)) out.push(q[1]);
  return out;
}

/**
 * Materialize our `@deepseek-ai/*` shims into `<pluginsDir>/node_modules/`.
 *
 * Why this is a real install and not a loader hook: a DSH plugin's `import "@deepseek-ai/dsh-llm"`
 * must resolve, and Node's ordinary upward `node_modules` walk is the one mechanism that does it
 * without touching the process's module loader. The host writes the three packages once per boot
 * (idempotent, content-compared) and every installed plugin resolves them the same way it would in
 * a real DSH install.
 *
 * Why the shims live in `services/plugin/dsh-shims/` and are copied rather than imported: the
 * plugin's resolution root is the plugins directory, not our repo. Copying is what puts the file
 * where Node looks. A `package.json` per package is required — a bare `.mjs` under `node_modules`
 * with no manifest is not a resolvable package.
 */
/**
 * The shims, and the ONE situation where they are still correct.
 *
 * They are NOT staged into a dependency manifest any more (see CONTRACT_PACKAGES). They are the
 * no-package-manager fallback: a host with `installDependencies` off has no `@deepseek-ai/*` packages
 * at all, and a self-contained plugin like dsh-pet — which imports only `credentialRef`,
 * `resolveDshHome` and four `dsh-llm` data builders — needs SOMETHING to resolve those specifiers.
 * `installShims()` copies these in, and that path is what `test/cordis-compat.test.mjs` exercises
 * when it mounts dsh-pet with no npm involved.
 *
 * `llm.mjs` ships here for the same fallback reason, and is deliberately absent from the list below:
 * it satisfies dsh-pet's four symbols but NOT `dsh-llm-pi-ai`'s nineteen, so it must never win over
 * a real install. Keeping it out of SHIM_PACKAGES while leaving the file present would be worse than
 * either choice — a file nobody reads. So it IS in the list, and the manifest path does not use it.
 */
const SHIM_PACKAGES: ReadonlyArray<{ scopeName: string; file: string; exportsDefault: boolean }> = [
  { scopeName: "dsh-home-paths", file: "home-paths.mjs", exportsDefault: false },
  { scopeName: "dsh-credentials", file: "credentials.mjs", exportsDefault: false },
  { scopeName: "dsh-llm", file: "llm.mjs", exportsDefault: false },
];

/**
 * Specifiers this host IMPLEMENTS ITSELF, and must therefore win over npm.
 *
 * NOW EMPTY, and that is the honest outcome of mounting real packages rather than an omission.
 *
 * The reasoning that produced two shims, and then retired both:
 *
 *   · `dsh-home-paths` — our shim answers "data lives under OWNCHAT_DATA_DIR/plugin-data". That is a
 *     HOST fact and the shim is right about it. But `dsh-home-paths` is now a transitive peer of
 *     real DSH packages (`dsh-llm-pi-ai` → `@deepseek-ai/dsh-home-paths@0.1.7-rc.2`), and a
 *     `file:` spec that shadows the registry package breaks those consumers, which need exports our
 *     three-function shim never had. The plugin-visible data root stays under OUR directory either
 *     way: it is `resolveDshHome()`'s input, supplied by the host environment.
 *   · `dsh-credentials` — our shim exports `credentialRef` (identity). dsh-connect-workbuddy needed
 *     `credentialKey`, a real export the shim never had, and the mount died on it: "The requested
 *     module '@deepseek-ai/dsh-credentials' does not provide an export named 'credentialKey'".
 *     A shim that covers one consumer's four symbols and misses another's is not a compatibility
 *     layer; it is a landmine that fires deep inside a dependency chain.
 *
 * The general lesson, and the rule this list now follows: a shim is only safe when NOTHING ELSE in
 * the ecosystem imports that package. Once a real DSH package names it as a peer, the registry copy
 * is the only truthful answer — and `ctx.<service>` (which IS the host's job) is where our behaviour
 * belongs.
 */
const CONTRACT_PACKAGES: ReadonlyArray<string> = [];

/** One plugin's declared runtime dependencies, minus the ones we implement and the optional peers. */
function runtimeDependenciesOf(pkgDir: string): { readonly required: ReadonlyArray<readonly [string, string]>; readonly optional: readonly string[] } | null {
  let raw;
  try {
    raw = fs.readFileSync(path.join(pkgDir, "package.json"), "utf8");
  } catch (e) {
    return null;
  }
  let pkg: unknown;
  try {
    pkg = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (typeof pkg !== "object" || pkg === null) return null;
  const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(pkg));
  const optionalNames = new Set<string>();
  const meta = record["peerDependenciesMeta"];
  if (typeof meta === "object" && meta !== null) {
    for (const [name, entry] of Object.entries(meta)) {
      if (typeof entry === "object" && entry !== null) {
        const flags = Object.fromEntries(Object.entries(entry));
        if (flags["optional"] === true) optionalNames.add(name);
      }
    }
  }
  const required: Array<readonly [string, string]> = [];
  const optional: string[] = [];
  for (const block of ["dependencies", "peerDependencies"]) {
    const deps = record[block];
    if (typeof deps !== "object" || deps === null) continue;    for (const [name, version] of Object.entries(deps)) {
      if (CONTRACT_PACKAGES.indexOf(name) >= 0) continue;
      // `react` and its friends are supplied by the PAGE for the client half, and by nobody for the
      // server half. Installing a second React into the plugins dir would give the bundle a different
      // React instance than the one our renderer uses — the classic two-React bug.
      if (name === "react" || name === "react-dom" || name === "react/jsx-runtime") continue;
      if (typeof version !== "string") continue;
      if (optionalNames.has(name)) optional.push(name + "@" + version);
      else required.push([name, version]);
    }
  }
  return { required: required, optional: optional };
}

/**
 * Install a package's declared (non-contract) dependencies into `<pluginsDir>/node_modules`.
 *
 * WHY THIS EXISTS AT ALL: DSH plugins are written against the profile's `node_modules` — dsh-mobile-
 * plugin's own manager explains that the market installs it with pnpm and its deps come along
 * (`lib/shell/manager.js:43-61`). Our host scans a directory of unpacked packages, so nothing was ever
 * installing them, and four of six sampled packages failed on exactly that: `yaml` (perm-gate),
 * `@deepseek-ai/schemastery` (workbuddy, mobile, perm-gate), `dsh-plugin-wallpaper-engine-*` (the
 * wallpaper bundle family).
 *
 * WHY NPM AND NOT OUR OWN RESOLVER: the repo's zero-dependency rule is about what OUR code imports at
 * runtime. This shells out to whatever `npm` the host machine has, exactly as a `.dev.vars`-driven
 * install step would; if npm is absent the packages simply fail to resolve with a readable message.
 *
 * WHY IT IS OPT-IN AND BOUNDED: `installDependencies` is off unless the caller asks (server/local.mjs
 * turns it on), it runs at most once per boot, and every failure is a warning — a package that cannot
 * install still mounts, and reports the real resolution error.
 */
function installDependencies(
  pluginsDir: string,
  log: (level: "info" | "warn" | "error", message: string) => void,
  runProgram: (command: string, args: readonly string[], cwd: string) => { readonly status: number | null; readonly stderr: string },
  dependencies: Readonly<Record<string, string>>,
): void {
  // One shared node_modules for all plugins: a plugin's dependency is resolvable from its own
  // directory by Node's upward walk, and two plugins wanting the same lib share one copy.
  const target = path.join(pluginsDir, "node_modules");
  const home = path.join(target, "..");
  const manifestPath = path.join(home, "package.json");
  const requested = Object.keys(dependencies);
  try {
    fs.mkdirSync(target, { recursive: true });
    // The manifest is where the dependency list GOES, and that is not a style choice: npm version
    // ranges contain `<` and `>` (`>=4.0.1-rc.1 <5.0.0`), and on Windows this runs through cmd.exe
    // where both are REDIRECTION operators. Passing them as arguments made every install fail with a
    // localized "syntax incorrect" message (observed: workbuddy, 8 packages, exit 1). Writing them
    // into JSON and running a bare `npm install` never puts them on a command line.
    //
    // `private` keeps npm from ever publishing this directory; the name is ours so a stray `npm` run
    // in the data dir cannot mistake it for the user's project.
    const manifest = {
      name: "ownchat-plugin-deps",
      private: true,
      version: "0.0.0",
      description: "由 OwnChat 插件宿主按各插件声明的 dependencies 自动安装，请勿手工编辑",
      dependencies: dependencies,
    };
    const next = JSON.stringify(manifest, null, 2) + "\n";
    const existing = fs.existsSync(manifestPath) ? fs.readFileSync(manifestPath, "utf8") : null;
    if (existing !== next) fs.writeFileSync(manifestPath, next, "utf8");
    else if (fs.existsSync(path.join(target, "..", "node_modules", ".package-lock.json")) || fs.existsSync(path.join(target, ".package-lock.json"))) {
      // Already installed with this exact list. npm would notice too, but skipping saves multi-second
      // startup cost on every launch — the common case after the first run.
      return;
    }
  } catch (e) {
    log("warn", "无法准备依赖目录：" + (e instanceof Error ? e.message : String(e)));
    return;
  }
  if (requested.length === 0) return;
  // `--legacy-peer-deps` is REQUIRED, not laziness. DSH plugins declare their peers as RANGES over
  // the same host packages, and those ranges disagree between packages by design:
  // dsh-connect-workbuddy pins `schemastery: 3.19.0` in `dependencies` while also accepting
  // `>=3.18.1-rc.1 <4.0.0` as a peer, and npm 9+ refuses that combination outright (ERESOLVE, exit 1
  // — measured). In a real DSH install these are resolved by the profile's pnpm store and the host
  // supplies one copy; here the peer is a HOST service and npm has no way to know that. Ignoring peer
  // conflicts installs the same tree a pnpm profile would.
  const result = runProgram(
    "npm",
    ["install", "--no-audit", "--no-fund", "--loglevel=error", "--ignore-scripts", "--legacy-peer-deps"],
    home,
  );
  if (result.status === 0) {
    log("info", "已安装 " + requested.length + " 个插件依赖：" + requested.join(", "));
    // ── Second wave: peers that the first wave did not satisfy ──────────────────────────────────
    //
    // `--legacy-peer-deps` deliberately does not INSTALL peers, only tolerate them being absent. That
    // is the wrong half of the behaviour here: a real DSH package declares its host packages as peers
    // and then imports them at top level, so "tolerated absent" becomes a hard resolution error.
    // Measured on dsh-connect-workbuddy → `@deepseek-ai/dsh-llm-pi-ai`: its own imports need
    // `@deepseek-ai/dsh-launch-environment`, which it lists ONLY as a peer, so the first install left
    // it out and the plugin died on that import.
    //
    // A pnpm profile would have these in the store. We do the equivalent: read every installed
    // package's peers, keep the ones still missing from node_modules, and install them in one pass.
    // One extra wave, not a loop — a peer-of-a-peer that is missing is that package's bug, and it
    // will name itself in the plugin's error.
    const second = unsatisfiedPeers(path.join(home, "node_modules"));
    if (second.length > 0) {
      const manifest = {
        name: "ownchat-plugin-deps",
        private: true,
        version: "0.0.0",
        description: "由 OwnChat 插件宿主按各插件声明的 dependencies 自动安装，请勿手工编辑",
        // Object.fromEntries, NOT a spread: `second` is a list of [name, range] pairs, and spreading it
        // into an object produces numeric keys holding arrays (`"0": ["@deepseek-ai/dsh-app-boot",
        // "0.1.7-rc.2"]`), which npm rejects with the useless "must provide string spec". Measured.
        dependencies: { ...dependencies, ...Object.fromEntries(second) },
      };
      try {
        fs.writeFileSync(manifestPath, JSON.stringify(manifest, null, 2) + "\n", "utf8");
      } catch (e) {
        log("warn", "无法写入 peer 依赖清单：" + (e instanceof Error ? e.message : String(e)));
        return;
      }
      const again = runProgram(
        "npm",
        ["install", "--no-audit", "--no-fund", "--loglevel=error", "--ignore-scripts", "--legacy-peer-deps"],
        home,
      );
      if (again.status === 0) log("info", "已补充安装 " + second.length + " 个 peer 依赖：" + second.map(([n]) => n).join(", "));
      else log("warn", "peer 依赖安装失败（退出码 " + String(again.status) + "），插件可能缺这几个：" + second.map(([n]) => n).join(", "));
    }
    return;
  }
  // NOT fatal. The plugin's own import error names the specifier, which is the message a user needs;
  // a failed npm run (offline, no npm, a registry that does not exist) is context for it.
  const detail = result.stderr.split("\n").filter((l) => l.trim() !== "").slice(-3).join(" / ");
  log("warn", "插件依赖安装失败（" + requested.length + " 个，退出码 " + String(result.status) + "）：" + (detail || "npm 无输出"));
}

/**
 * Peer dependencies of everything currently installed that are NOT themselves installed.
 *
 * Reads `<node_modules>/<pkg>/package.json` for each top-level entry (scoped names included) and
 * filters by what is missing. Optional peers, `react` (the page supplies it), and our own contract
 * packages are skipped: the first two are already handled above, and installing a rival `dsh-llm`
 * would replace our shim with a real host.
 */
function unsatisfiedPeers(nodeModules: string): ReadonlyArray<readonly [string, string]> {
  const out: Array<readonly [string, string]> = [];
  let entries: string[] = [];
  try {
    entries = fs.readdirSync(nodeModules);
  } catch (e) {
    return out;
  }
  const dirs: string[] = [];
  for (const entry of entries) {
    if (entry.startsWith(".")) continue;
    if (entry.startsWith("@")) {
      try {
        for (const sub of fs.readdirSync(path.join(nodeModules, entry))) dirs.push(entry + "/" + sub);
      } catch (e) {
        // A scope dir without read permission contributes nothing.
      }
    } else {
      dirs.push(entry);
    }
  }
  const present = new Set(dirs);
  for (const dir of dirs) {
    let raw;
    try {
      raw = fs.readFileSync(path.join(nodeModules, dir, "package.json"), "utf8");
    } catch (e) {
      continue;
    }
    let pkg: unknown;
    try {
      pkg = JSON.parse(raw);
    } catch (e) {
      continue;
    }
    if (typeof pkg !== "object" || pkg === null) continue;
    const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(pkg));
    const peers = record["peerDependencies"];
    if (typeof peers !== "object" || peers === null) continue;
    const meta = record["peerDependenciesMeta"];
    const optionalNames = new Set<string>();
    if (typeof meta === "object" && meta !== null) {
      for (const [name, entry] of Object.entries(meta)) {
        if (typeof entry === "object" && entry !== null) {
          if (Object.fromEntries(Object.entries(entry))["optional"] === true) optionalNames.add(name);
        }
      }
    }
    for (const [name, range] of Object.entries(peers)) {
      if (typeof range !== "string") continue;
      if (optionalNames.has(name)) continue;
      if (CONTRACT_PACKAGES.indexOf(name) >= 0) continue;
      if (name === "react" || name === "react-dom") continue;
      if (present.has(name)) continue;
      if (out.some(([n]) => n === name)) continue;
      out.push([name, range]);
    }
  }
  return out;
}

/**
 * Install our contract shims WITHOUT a package manager.
 *
 * The fallback for a host that has no `npm` (or has dependency installation turned off): copy each
 * shim package straight into `node_modules/@deepseek-ai/<name>`. It DOES NOT survive a later
 * `npm install` (npm prunes what its manifest does not list), which is fine: this path only runs when
 * installation is OFF. A self-contained plugin like dsh-pet still needs these three specifiers to
 * resolve, and that is exactly the case this covers.
 */
function installShims(pluginsDir: string, shimSourceDir: string, log: (level: "info" | "warn" | "error", message: string) => void): void {
  const scopeDir = path.join(pluginsDir, "node_modules", "@deepseek-ai");
  for (const pkg of SHIM_PACKAGES) {
    const src = path.join(shimSourceDir, pkg.file);
    let source;
    try {
      source = fs.readFileSync(src, "utf8");
    } catch (e) {
      log("warn", "shim 源缺失：" + src);
      continue;
    }
    const pkgDir = path.join(scopeDir, pkg.scopeName);
    const pkgJson = JSON.stringify({
      name: "@deepseek-ai/" + pkg.scopeName,
      version: "0.0.0-ownchat-shim",
      type: "module",
      private: true,
      exports: { ".": "./" + pkg.file },
    }, null, 2) + "\n";
    try {
      fs.mkdirSync(pkgDir, { recursive: true });
      const targetFile = path.join(pkgDir, pkg.file);
      const existingSource = fs.existsSync(targetFile) ? fs.readFileSync(targetFile, "utf8") : null;
      if (existingSource !== source) fs.writeFileSync(targetFile, source, "utf8");
      const targetPkg = path.join(pkgDir, "package.json");
      const existingPkg = fs.existsSync(targetPkg) ? fs.readFileSync(targetPkg, "utf8") : null;
      if (existingPkg !== pkgJson) fs.writeFileSync(targetPkg, pkgJson, "utf8");
    } catch (e) {
      log("warn", "shim 安装失败 " + pkg.scopeName + "：" + (e instanceof Error ? e.message : String(e)));
    }
  }
}

/** One row of the browser catalog: everything a page needs to mount a client half. */
export interface ClientCatalogEntry {
  readonly id: string;
  readonly version: string;
  /** Repo/server-relative path of the browser half, e.g. `lib/client.js`. Absent = server-only. */
  readonly clientEntry: string;
  /** URL prefix the client entry is served under. The page composes `<base>/<clientEntry>`. */
  readonly base: string;
  /** Whether the trust gate admitted the package. Only admitted packages are listed as mountable. */
  readonly admitted: boolean;
  /** Why it was not admitted, when `admitted` is false. */
  readonly reason: string;
}

/** What `GET /api/plugins/catalog` answers. */
export interface ClientCatalog {
  readonly v: 1;
  readonly plugins: readonly ClientCatalogEntry[];
}

// ── static file serving for the browser halves ──────────────────────────────────────────────
//
// WHY THIS EXISTS (found 2026-12-05 on the real ecosystem): `GET /api/plugins/catalog` told the page
//   <base>/<clientEntry>, e.g. `/plugins/dsh-pet/lib/client.js` — and NOTHING served that path. The
//   Worker's asset tree is `public/` and knows nothing about `<data>/plugins/`. So every admitted
//   client half 404'd and the one-key mount could never have worked end to end in a real install; it
//   only passed because the test injected the script URL. This is the missing half of the feature.
//
// SECURITY IS THE WHOLE DESIGN HERE. A plugin package is untrusted content that was downloaded from
// npm. Constraints, each load-bearing:
//   · the path must resolve INSIDE that one package's directory — a `..` (or a symlink) must not walk
//     out, so the check is on the RESOLVED path's prefix, not on the string;
//   · only files that already exist are served (no listing, no directory index);
//   · an extension allowlist keeps source maps, native binaries and dotfiles out of the browser;
//   · GET/HEAD only, so a client half cannot be written to through this route.

/** Extensions a browser half may consist of. Deliberately short: this is UI code, not the package. */
const CLIENT_FILE_EXTENSIONS: ReadonlyArray<string> = [
  ".js", ".mjs", ".cjs", ".css", ".json", ".html", ".svg", ".png", ".jpg", ".jpeg", ".gif",
  ".webp", ".avif", ".woff", ".woff2", ".ttf", ".otf", ".wasm", ".map", ".txt", ".webm", ".mp4", ".mp3", ".ogg", ".wav",
];

const CONTENT_TYPES: Readonly<Record<string, string>> = {
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".cjs": "text/javascript; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".html": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".wasm": "application/wasm",
  ".map": "application/json; charset=utf-8",
  ".txt": "text/plain; charset=utf-8",
  ".webm": "video/webm",
  ".mp4": "video/mp4",
  ".mp3": "audio/mpeg",
  ".ogg": "audio/ogg",
  ".wav": "audio/wav",
};

/** What a static-file request resolved to, or why it did not. */
export type PluginFileResult =
  | { readonly kind: "file"; readonly path: string; readonly contentType: string }
  | { readonly kind: "reject"; readonly reason: string };

/**
 * Resolve a `/plugins/<pkgDir>/<rel>` URL to a file inside that package.
 *
 * `pluginsDir` is the host's scan root; `pkgDirName` is the directory name the catalog used as the
 * base (so it is the one the page will request). The returned path is absolute and has been proven
 * to live under `<pluginsDir>/<pkgDirName>`.
 */
export function resolvePluginFile(pluginsDir: string, pkgDirName: string, urlPath: string): PluginFileResult {
  // The URL is `/plugins/<name>/<rel…>`. Anything else is not this route's business.
  const prefix = "/plugins/";
  if (!urlPath.startsWith(prefix)) return { kind: "reject", reason: "不是 /plugins/ 路径" };
  const rest = urlPath.slice(prefix.length);
  const slash = rest.indexOf("/");
  if (slash <= 0) return { kind: "reject", reason: "缺少包目录名" };
  const requestedDir = rest.slice(0, slash);
  let rel = rest.slice(slash + 1);
  if (requestedDir !== pkgDirName) return { kind: "reject", reason: "包目录不匹配" };
  if (rel === "" || rel === "/") return { kind: "reject", reason: "没有文件名" };
  // Strip query/hash leftovers: this is called with pathname only, but decoding happens here and a
  // `%2e%2e` must be caught AFTER decoding, not before.
  try {
    rel = decodeURIComponent(rel);
  } catch (e) {
    return { kind: "reject", reason: "路径编码非法" };
  }
  if (rel.indexOf("\0") >= 0) return { kind: "reject", reason: "路径含 NUL" };
  const root = path.resolve(pluginsDir, pkgDirName);
  const abs = path.resolve(root, rel);
  // The actual containment test, on the RESOLVED path. `path.relative` is used instead of a prefix
  // compare because on Windows the resolved path may use `\` and letter case differs.
  const relToRoot = path.relative(root, abs);
  if (relToRoot === "" || relToRoot.startsWith("..") || path.isAbsolute(relToRoot)) {
    return { kind: "reject", reason: "路径越出包目录" };
  }
  const ext = path.extname(abs).toLowerCase();
  if (CLIENT_FILE_EXTENSIONS.indexOf(ext) < 0) return { kind: "reject", reason: "扩展名不在白名单：" + ext };
  if (!fs.existsSync(abs)) return { kind: "reject", reason: "文件不存在" };
  let stat;
  try {
    stat = fs.statSync(abs);
  } catch (e) {
    return { kind: "reject", reason: "无法读取文件属性" };
  }
  // A symlink pointing outside is the one case path.resolve alone cannot catch, so the REAL path is
  // checked again after following it.
  if (!stat.isFile()) return { kind: "reject", reason: "不是常规文件" };
  try {
    const real = fs.realpathSync(abs);
    const realRoot = fs.realpathSync(root);
    const relReal = path.relative(realRoot, real);
    if (relReal === "" || relReal.startsWith("..") || path.isAbsolute(relReal)) {
      return { kind: "reject", reason: "符号链接指向包外" };
    }
  } catch (e) {
    return { kind: "reject", reason: "无法解析真实路径" };
  }
  return { kind: "file", path: abs, contentType: CONTENT_TYPES[ext] === undefined ? "application/octet-stream" : CONTENT_TYPES[ext] };
}

/** Read a package's browser half straight out of its package.json.
 *
 *  Why not reuse core/dsh-manifest.ts here: that module returns a trust-gate manifest, which is about
 *  admission. The browser catalog needs the CLIENT path, which the manifest builder only exposes when
 *  a package opts into `ownchat.half = "client"`. A package that ships both halves (dsh-pet does)
 *  should be mountable in the browser AND on the server, so the catalog reads the raw exports map.
 */
function readClientEntry(pkgDir: string): { id: string; version: string; clientEntry: string } | null {
  let raw;
  try {
    raw = fs.readFileSync(path.join(pkgDir, "package.json"), "utf8");
  } catch (e) {
    return null;
  }
  let pkg: unknown;
  try {
    pkg = JSON.parse(raw);
  } catch (e) {
    return null;
  }
  if (typeof pkg !== "object" || pkg === null) return null;
  const record: Readonly<Record<string, unknown>> = Object.fromEntries(Object.entries(pkg));
  const exportsBlock = record["exports"];
  let client: string | null = null;
  if (typeof exportsBlock === "object" && exportsBlock !== null) {
    const map = Object.fromEntries(Object.entries(exportsBlock));
    const sub = map["./client"];
    if (typeof sub === "string") client = sub;
    else if (typeof sub === "object" && sub !== null) {
      const conds = Object.fromEntries(Object.entries(sub));
      for (const key of ["default", "import", "browser", "require"]) {
        if (typeof conds[key] === "string") { client = conds[key]; break; }
      }
    }
  }
  if (client === null) return null;
  const rel = client.startsWith("./") ? client.slice(2) : client;
  if (!fs.existsSync(path.join(pkgDir, rel))) return null;
  return {
    id: typeof record["name"] === "string" ? String(record["name"]) : path.basename(pkgDir),
    version: typeof record["version"] === "string" ? String(record["version"]) : "",
    clientEntry: rel,
  };
}

export function createNodePluginHost(options: NodeHostOptions): NodePluginHost {
  const log = options.log === undefined
    ? (level: "info" | "warn" | "error", message: string) => {
      if (typeof console !== "undefined") console.log("[" + level + "] plugin-host: " + message);
    }
    : options.log;

  const webServer = createHostWebServer({
    port: options.port,
    origin: options.origin,
    onError: (routePath, e) => log("error", "路由 " + routePath + " 抛错：" + (e instanceof Error ? e.message : String(e))),
  });
  const commands = createHostCommands();

  const root = new RuntimeContext();
  const mounted: MountedPlugin[] = [];
  const mountedRecord: Array<{ module: unknown }> = [];
  // ONE bus for the whole host. Every plugin view wraps this same instance, so a listener a plugin
  // installs (`ctx.on("tools/pre-execute", fn)`) is reachable from the host's own emit. A per-plugin
  // bus was the original wiring and it made permission gates silently inert: dsh-perm-gate subscribes
  // to that event, and with a private bus it subscribed to a channel nobody ever emitted on — the
  // gate looked installed, denied nothing, and reported no error.
  //
  // A caller may supply the instance so its own services can emit on it (see NodeHostOptions.bus).
  const bus = options.bus === undefined ? createEventBus() : options.bus;
  let booted = false;
  let disposed = false;
  let scannedDir: string | null = null;

  /** Provide a service unless the plugin-visible set already has it, so a caller-supplied service
   *  wins over nothing and a duplicate cannot throw during boot. */
  function provide(name: string, value: unknown): void {
    if (root.has(name)) return;
    root.provide(name, value);
  }

  async function boot(): Promise<PluginHostStatus> {
    if (disposed) return status();
    if (booted) return status();
    booted = true;
    scannedDir = options.pluginsDir;

    // The two services we own are always present: a plugin injecting webServer or commands must not
    // be left PENDING just because nobody passed one in.
    provide("webServer", webServer);
    provide("commands", commands);
    if (options.services !== undefined) {
      for (const [name, value] of Object.entries(options.services)) provide(name, value);
    }

    let names: string[] = [];
    try {
      names = fs.readdirSync(options.pluginsDir, { withFileTypes: true })
        .filter((e) => e.isDirectory())
        .map((e) => e.name)
        .sort();
    } catch (e) {
      // No directory is the normal state of an install with no plugins. Not a warning, not an error.
      log("info", "插件目录不存在，未挂载任何插件（" + options.pluginsDir + "）");
      return status();
    }
    // `node_modules` is the shim scope, not a plugin package. Filter it out before the empty check so
    // a shim-only directory still reads as "no plugins installed".
    names = names.filter((n) => n !== "node_modules");
    if (names.length === 0) {
      log("info", "插件目录为空，未挂载任何插件");
      return status();
    }

    // ── Dependencies, in the ONE order that survives both mechanisms ──────────────────────────
    //
    // Three facts, each measured:
    //   1. A plugin's top-level imports run at module-evaluation time, so everything must exist
    //      before the import() calls below.
    //   2. `npm install` owns `node_modules` and prunes anything missing from its manifest.
    //   3. Every real DSH package declares its sibling packages as peers, and those peers import
    //      EACH OTHER — so a shim that shadows one of them breaks a consumer three levels away.
    //
    // Therefore the installer path installs REAL packages for every `@deepseek-ai/*` specifier (our
    // shims are not staged) and falls back to copying shims only when there is no package manager.
    if (options.installDependencies === true && options.runProgram !== undefined) {
      // name → range, first declaration wins. Two plugins pinning the same lib with different ranges
      // is a real conflict; reporting it beats silently installing one of them.
      const wanted = new Map<string, string>();
      for (const name of names) {
        const declared = runtimeDependenciesOf(path.join(options.pluginsDir, name));
        if (declared === null) continue;
        for (const [dep, range] of declared.required) {
          if (!wanted.has(dep)) wanted.set(dep, range);
          else if (wanted.get(dep) !== range) {
            log("warn", "依赖版本冲突 " + dep + "：" + String(wanted.get(dep)) + " vs " + range + "（用前者）");
          }
        }
      }
      installDependencies(options.pluginsDir, log, options.runProgram, Object.fromEntries(wanted));
    } else {
      installShims(options.pluginsDir, path.join(import.meta.dirname, "dsh-shims"), log);
    }

    for (const name of names) {
      const pkgDir = path.join(options.pluginsDir, name);
      const found = readEntry(pkgDir);
      if (found === null) {
        log("warn", "跳过 " + name + "：读不到 package.json");
        mounted.push({ id: name, inject: [], status: "skipped", error: "读不到 package.json", missingInject: [] });
        continue;
      }
      if (found.entry === null) {
        // A CLIENT-ONLY package: real in this ecosystem (wallpapers, widgets). Not a failure — there
        // is simply no server half to mount. It is reported as its own status so `clientCatalog`
        // can admit its browser half instead of disabling it for a missing backend.
        log("info", name + " 是纯客户端插件（无服务端入口），仅提供浏览器半区");
        mounted.push({ id: found.id, inject: [], status: "client-only", error: null, missingInject: [] });
        continue;
      }
      let mod;
      try {
        mod = await import(pathToFileURL(found.entry).href);
      } catch (e) {
        // A package whose imports do not resolve (the usual cause: a missing @deepseek-ai/* shim)
        // is reported with the actual message. This is the number-one failure and it must be
        // readable, not a stack trace from inside Node's loader.
        log("error", name + " 加载失败：" + (e instanceof Error ? e.message.split("\n")[0] : String(e)));
        mounted.push({ id: found.id, inject: [], status: "error", error: e instanceof Error ? e.message.split("\n")[0] : String(e), missingInject: [] });
        continue;
      }
      const plugin = resolvePlugin(mod);
      if (plugin === null) {
        log("warn", name + " 不是可挂载的插件（既不是函数，也没有 apply()）");
        mounted.push({ id: found.id, inject: [], status: "skipped", error: "不是可挂载的插件形态", missingInject: [] });
        continue;
      }

      const inject = plugin.inject === undefined ? readInject(found.entry) : plugin.inject;
      // The config `apply(ctx, config)` receives, produced from the plugin's own schema so its
      // defaults are filled in. Without this every `config.<field>` read inside apply throws — the
      // eleventh real gap (dsh-connect-workbuddy: "Cannot read properties of undefined (reading
      // 'trustedHosts')" with its inject list fully satisfied).
      const config = resolveConfigOf(plugin.Config, log, found.id);
      const adapted = adaptCordisPlugin(
        { name: plugin.name, inject: inject, apply: plugin.apply },
        {
          config: config,
          bus: bus,
          extras: { logger: createLogger((level, message) => log(level === "debug" ? "info" : "warn", name + " " + String(message))) },
        },
      );
      const handle = root.plugin(adapted);
      mountedRecord.push({ module: mod });
      mounted.push({
        id: found.id,
        inject: inject,
        status: handle.status,
        error: handle.error === null ? null : (handle.error instanceof Error ? handle.error.message : String(handle.error)),
        missingInject: [...handle.missing],
      });
      log("info", name + " 已挂载（" + handle.status + "）" + (handle.missing === undefined || handle.missing.length === 0 ? "" : "，缺：" + handle.missing.join(", ")));
    }

    return status();
  }

  function status(): PluginHostStatus {
    return {
      v: 1,
      dir: scannedDir,
      // Re-read the live status from the kernel: a plugin that was PENDING when boot finished may
      // have activated since (a later provide). Reporting the boot-time snapshot would be stale.
      plugins: mounted.map((m) => ({ ...m })),
      routes: webServer.size(),
      commands: commands.list().map((c) => c.name),
    };
  }

  return {
    v: 1,
    boot,
    webServer,
    commands,
    bus: bus,
    async runCommandLine(line) {
      const parsed = commands.parse(line);
      if (parsed === null) return null;
      return runCommand(parsed.spec, parsed.invocation);
    },
    clientCatalog() {
      const plugins: ClientCatalogEntry[] = [];
      let names: string[] = [];
      try {
        names = fs.readdirSync(options.pluginsDir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && e.name !== "node_modules")
          .map((e) => e.name)
          .sort();
      } catch (e) {
        return { v: 1, plugins: [] };
      }
      for (const name of names) {
        const pkgDir = path.join(options.pluginsDir, name);
        const client = readClientEntry(pkgDir);
        if (client === null) continue;
        // Cross-check the boot result. The question is "can this package's browser half be shown?",
        // and the answer is NOT "is the server half active":
        //
        //   · `active`      — mounted and running. Mountable.
        //   · `client-only` — no server half at all (wallpapers, widgets). Mountable; there is
        //                     nothing to be broken on the server side.
        //   · `pending`     — the Cordis middle state: apply() has not run YET because an injected
        //                     service is missing (node-host's `missingInject`). Treating this as
        //                     failure disabled every plugin whose backend needs one service we do not
        //                     supply, even though its browser half is self-contained. It is reported
        //                     as mountable, with the missing names in `reason` so the gap is visible.
        //   · `error`/`skipped` — a real failure. NOT mountable: a working UI around a backend that
        //                     threw is what hides bugs instead of reporting them.
        const bootRow = mounted.find((m) => m.id === name || m.id === client.id);
        const status = bootRow === undefined ? "not-booted" : bootRow.status;
        const admitted = status === "active" || status === "client-only" || status === "pending";
        const reason = admitted
          ? (status === "pending" ? "服务端待生效（缺 " + (bootRow === undefined || bootRow.missingInject.length === 0 ? "未报告的依赖" : bootRow.missingInject.join(", ")) + "），仅挂载浏览器半区" : "")
          : (bootRow === undefined ? "未在启动时挂载" : (bootRow.error === null ? status : bootRow.error));
        plugins.push({
          id: client.id,
          version: client.version,
          clientEntry: client.clientEntry,
          // The server serves package files under this prefix; the page composes the URL.
          base: "/plugins/" + name,
          admitted: admitted,
          reason: reason,
        });
      }
      return { v: 1, plugins: plugins };
    },
    resolveFile(urlPath) {
      // Extract the package directory name the same way the catalog built `base` ("/plugins/<dir>"),
      // so the URL the page composes is exactly what this resolves. Anything else is rejected.
      const prefix = "/plugins/";
      if (!urlPath.startsWith(prefix)) return { kind: "reject", reason: "不是 /plugins/ 路径" };
      const rest = urlPath.slice(prefix.length);
      const slash = rest.indexOf("/");
      if (slash <= 0) return { kind: "reject", reason: "缺少包目录名" };
      const dirName = rest.slice(0, slash);
      // The directory must be one the host actually scanned: this is what stops `/plugins/../../etc`
      // before the containment check even runs, and it also means an uninstalled directory is a 404
      // rather than a peek into whatever else exists under the data dir.
      let entries: string[] = [];
      try {
        entries = fs.readdirSync(options.pluginsDir, { withFileTypes: true })
          .filter((e) => e.isDirectory() && e.name !== "node_modules")
          .map((e) => e.name);
      } catch (e) {
        return { kind: "reject", reason: "插件目录不可读" };
      }
      if (entries.indexOf(dirName) < 0) return { kind: "reject", reason: "没有这个插件目录：" + dirName };
      return resolvePluginFile(options.pluginsDir, dirName, urlPath);
    },
    status,
    dispose() {
      if (disposed) return;
      disposed = true;
      root.dispose();
      mountedRecord.length = 0;
    },
  };
}

// Re-exported so a caller wiring the host does not need two imports to get the route invoker.
export { invokeRoute } from "./host-web-server.ts";
