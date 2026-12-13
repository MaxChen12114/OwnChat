// core/dsh-manifest.ts — translate a DSH plugin package into our 7-field bundle manifest.
//
// WHY THIS IS A TRANSLATOR AND NOT A MAPPING TABLE
//
// The two ecosystems describe different things with similar-looking words:
//
//   · DSH's `dsh` block says how the package plugs into DSH: `dsh.bundle.patch` (a Cordis config
//     fragment), `dsh.client` (the browser half's loader contract), `dsh.compatibility.dshReleases`.
//   · Our trust gate's manifest says what the package may TOUCH in the host: `capabilities` (the
//     environment bits: unlocked / pcEnabled / localExec / ...) and `slots` (DOM mount points).
//
// There is no honest 1:1 between "inject: webServer,llm,commands" and "capabilities: unlocked".
// One names host SERVICES the plugin calls; the other names ENVIRONMENT CONDITIONS the host must
// satisfy. Inventing a mapping (webServer → unlocked) would produce a manifest that passes the gate
// and then fails at runtime, which is exactly the "declared but unmeasurable" failure the gate was
// built to prevent.
//
// So this file does two things and refuses to do a third:
//   1. It reads what the package ACTUALLY declares and reports it structurally — inject services,
//      client contract, compatibility range, required node version, entry points.
//   2. It emits a valid 7-field manifest from what can be derived without guessing: id/version/
//      entry/format are in package.json; `trust` is a policy decision (see deriveTrust); `slots`
//      and `capabilities` come from an explicit `ownchat` block if the package carries one, and are
//      EMPTY otherwise — empty is honest ("this package requests nothing from our capability
//      system"), and the gate treats an empty request as "grants nothing", never as "grants all".
//   3. It does NOT invent capabilities. A package that needs host services we have not implemented
//      is reported as such (`unsatisfiedInject`), so the host can say "we cannot run this yet and
//      here is exactly what is missing" instead of mounting a plugin that will throw.
//
// That third refusal is what makes the translator useful: `analyzeDshPackage()` returns the gap
// list, and a host UI can show it. "Compatible" becomes a measurement, not a claim.
//
// @module core/dsh-manifest

import type { BundleEntryFormat, BundleTrustLevel } from "./trust-gate.ts";

/** One thing the package says about itself, kept verbatim so nothing is lost in translation. */
export interface DshPackageFacts {
  /** npm name, e.g. "dsh-pet". */
  readonly name: string;
  /** Semver as published. */
  readonly version: string;
  /** `package.json.main` — the server half's entry, or null when absent. */
  readonly main: string | null;
  /** `exports["."]` resolved to a path, or null. Preferred over `main` when both exist. */
  readonly serverEntry: string | null;
  /** `exports["./client"]` resolved to a path, or null (no browser half). */
  readonly clientEntry: string | null;
  /** `dsh.bundle.patch` — the Cordis config fragment the package wants inserted. */
  readonly patch: string | null;
  /** `dsh.client` — the browser half's loader contract (`inject`, `platform`). */
  readonly client: Readonly<Record<string, unknown>> | null;
  /** `dsh.compatibility.dshReleases` — version → "compatible" | ... as declared. */
  readonly compatibility: Readonly<Record<string, string>> | null;
  /** `peerDependencies` — the host packages the author expects to find installed. */
  readonly peerDependencies: Readonly<Record<string, string>>;
  /** `engines.node` — the Node range the package needs. */
  readonly nodeRange: string | null;
  /** The Cordis `inject` list, read from the server entry's source when derivable. */
  readonly inject: readonly string[];
  /** Our own extension block: `ownchat` in package.json. Absent = the package says nothing about us. */
  readonly ownchat: OwnchatBlock | null;
}

/** The opt-in block a DSH package can carry to declare OUR contract explicitly. */
export interface OwnchatBlock {
  /** Overrides the bundle id. Needed when the npm name is scoped or not a legal bundle id. */
  readonly id?: string;
  readonly capabilities?: readonly string[];
  readonly slots?: readonly string[];
  /** Overrides the derived trust tier. Only meaningful for a package we have reviewed. */
  readonly trust?: BundleTrustLevel;
  /** Which entry our loader should use: the server half (Node) or the client half (browser). */
  readonly half?: "server" | "client";
}

/** A host service the package injects, with whether OUR host can currently satisfy it. */
export interface InjectGap {
  readonly service: string;
  /** True when the host supplies it. Filled in by the caller, who owns the host's service table. */
  readonly satisfied: boolean;
}

/** The full analysis: what the package is, and what it would take to run it here. */
export interface DshAnalysis {
  readonly facts: DshPackageFacts;
  /** The 7-field manifest this package translates to (`null` when it cannot be built at all). */
  readonly manifest: DshManifest | null;
  /** Why the manifest is null, or why it carries empty capability/slot lists. */
  readonly notes: readonly string[];
  /** Errors that make the package untranslatable (missing name/version, unsafe entry path, ...). */
  readonly errors: readonly string[];
}

/** Exactly the gate's 7 required fields. Typed here so a field rename breaks at compile time. */
export interface DshManifest {
  readonly id: string;
  readonly version: string;
  readonly entry: string;
  readonly format: BundleEntryFormat;
  readonly capabilities: readonly string[];
  readonly slots: readonly string[];
  readonly trust: BundleTrustLevel;
}

function isRecord(v: unknown): v is Readonly<Record<string, unknown>> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Same lineage as the trust gate's helper of the same name: a type guard, not an assertion. */
function isStringArray(v: unknown): v is readonly string[] {
  if (!Array.isArray(v)) return false;
  for (let i = 0; i < v.length; i++) if (typeof v[i] !== "string") return false;
  return true;
}

function strField(obj: Readonly<Record<string, unknown>>, key: string): string | null {
  const v = obj[key];
  return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
}

function recordOf(obj: Readonly<Record<string, unknown>>, key: string): Readonly<Record<string, unknown>> | null {
  const v = obj[key];
  return isRecord(v) ? v : null;
}

/** `exports["."]` / `main` → a relative file path, or null. Handles both string and condition-map forms. */
function resolveExportPath(exportsBlock: unknown, subpath: string): string | null {
  if (typeof exportsBlock === "string") return subpath === "." ? exportsBlock : null;
  if (!isRecord(exportsBlock)) return null;
  const target = exportsBlock[subpath];
  if (typeof target === "string") return target;
  if (!isRecord(target)) return null;
  // Condition maps: prefer `default`, then `import`, then `require`. A path is a path whichever
  // condition names it, and taking the first present one is the same rule Node applies at runtime.
  for (const cond of ["default", "import", "require", "node", "module"]) {
    const v = target[cond];
    if (typeof v === "string") return v;
  }
  return null;
}

/** Strip a leading "./" so the manifest's entry is repo-relative, which is what the gate expects. */
function normalizeEntry(p: string): string {
  return p.startsWith("./") ? p.slice(2) : p;
}

/**
 * Read the Cordis `inject` array out of a server entry's source.
 *
 * Why source text and not an import: importing a third-party package to read its metadata would
 * EXECUTE it, and a manifest check must never run the thing it is checking. `const inject = [...]`
 * is a stable, greppable shape (it is how Cordis itself finds it, through the module's export), and
 * a package that builds its inject list dynamically is reported as "indeterminate" rather than
 * guessed at.
 */
export function extractInject(source: string): { inject: readonly string[]; indeterminate: boolean } {
  // The literal may be `const inject = [` / `export const inject = [` / `var inject = [` and may
  // span lines. Take the first match and parse the string literals inside the brackets.
  const m = /(?:^|\n)\s*(?:export\s+)?(?:const|let|var)\s+inject\s*=\s*\[([^\]]*)\]/.exec(source);
  if (m === null) return { inject: [], indeterminate: true };
  const body = m[1];
  const out: string[] = [];
  for (const q of body.matchAll(/["']([^"']+)["']/g)) out.push(q[1]);
  return { inject: out, indeterminate: false };
}

/**
 * Trust tier. Deliberately conservative:
 *   · `core` only when the package carries an `ownchat.trust: "core"` block — that is an explicit
 *     statement by whoever reviewed it, and the gate still requires the id to be in the builtin
 *     whitelist, so this cannot self-authorize a third-party package.
 *   · `unsigned` otherwise. Not `signed`: a signature is cryptographic evidence, and claiming it on
 *     the package's behalf would be the fake-evidence failure the gate exists to prevent.
 * `unsigned` currently does not admit, which is correct — a fetched DSH package should not run just
 * because it translated cleanly. Admission needs either our signature or a human's explicit `core`
 * marking.
 */
function deriveTrust(ownchat: OwnchatBlock | null): BundleTrustLevel {
  if (ownchat !== null && ownchat.trust !== undefined) return ownchat.trust;
  return "unsigned";
}

/** Parse the `ownchat` block, keeping only known keys and rejecting wrong types loudly. */
function parseOwnchat(raw: unknown, errors: string[]): OwnchatBlock | null {
  if (raw === undefined) return null;
  if (!isRecord(raw)) {
    errors.push("ownchat 块必须是对象");
    return null;
  }
  const out: { id?: string; capabilities?: string[]; slots?: string[]; trust?: BundleTrustLevel; half?: "server" | "client" } = {};
  const idOverride = raw["id"];
  if (idOverride !== undefined) {
    if (typeof idOverride === "string" && idOverride.trim() !== "") out.id = idOverride.trim();
    else errors.push("ownchat.id 必须是非空字符串");
  }
  // The two grant lists are handled explicitly rather than through a shared loop: a loop over a
  // string array needs `as const` (or a cast) to keep `out[key]` assignable, and a cast here would
  // be an escape-ratchet entry bought for eight saved lines. Two blocks, no assertion.
  const capabilitiesValue = raw["capabilities"];
  if (capabilitiesValue !== undefined) {
    if (!isStringArray(capabilitiesValue)) errors.push("ownchat.capabilities 必须是字符串数组");
    else out.capabilities = capabilitiesValue.slice();
  }
  const slotsValue = raw["slots"];
  if (slotsValue !== undefined) {
    if (!isStringArray(slotsValue)) errors.push("ownchat.slots 必须是字符串数组");
    else out.slots = slotsValue.slice();
  }
  const trust = raw["trust"];
  if (trust !== undefined) {
    if (trust === "core" || trust === "signed" || trust === "unsigned") out.trust = trust;
    else errors.push("ownchat.trust 只能是 core / signed / unsigned，收到：" + JSON.stringify(trust));
  }
  const half = raw["half"];
  if (half !== undefined) {
    if (half === "server" || half === "client") out.half = half;
    else errors.push('ownchat.half 只能是 "server" / "client"，收到：' + JSON.stringify(half));
  }
  return out;
}

/**
 * Analyze one package.json.
 *
 * `packageJson` is the parsed object, `sourceOf` a callback that returns a file's text (or null).
 * The callback keeps this module pure: no fs, no fetch — the caller owns IO, which is what lets the
 * same code run in the build tools and in a Node-side host.
 */
export function analyzeDshPackage(
  packageJson: unknown,
  sourceOf: (relPath: string) => string | null,
): DshAnalysis {
  const errors: string[] = [];
  const notes: string[] = [];

  if (!isRecord(packageJson)) {
    return {
      facts: emptyFacts(),
      manifest: null,
      notes: notes,
      errors: ["package.json 不是对象"],
    };
  }

  const name = strField(packageJson, "name");
  const version = strField(packageJson, "version");
  if (name === null) errors.push("package.json 缺 name");
  if (version === null) errors.push("package.json 缺 version");

  const exportsBlock = packageJson["exports"];
  const main = strField(packageJson, "main");
  const serverEntryRaw = resolveExportPath(exportsBlock, ".") || main;
  const clientEntryRaw = resolveExportPath(exportsBlock, "./client");

  const dshBlock = recordOf(packageJson, "dsh");
  const bundleBlock = dshBlock === null ? null : recordOf(dshBlock, "bundle");
  const patch = bundleBlock === null ? null : strField(bundleBlock, "patch");
  const clientBlock = dshBlock === null ? null : recordOf(dshBlock, "client");
  const compatBlock = dshBlock === null ? null : recordOf(dshBlock, "compatibility");
  const releases = compatBlock === null ? null : recordOf(compatBlock, "dshReleases");

  const compatOut: Record<string, string> = {};
  if (releases !== null) {
    for (const [k, v] of Object.entries(releases)) if (typeof v === "string") compatOut[k] = v;
  }

  const peer = recordOf(packageJson, "peerDependencies");
  const peerOut: Record<string, string> = {};
  if (peer !== null) for (const [k, v] of Object.entries(peer)) if (typeof v === "string") peerOut[k] = v;

  const engines = recordOf(packageJson, "engines");
  const nodeRange = engines === null ? null : strField(engines, "node");

  const ownchat = parseOwnchat(packageJson["ownchat"], errors);

  // The inject list lives in the SOURCE, not in package.json. Read it only from the server entry we
  // would actually load, and treat "cannot find it" as indeterminate rather than "injects nothing":
  // a plugin that injects nothing and one whose list we failed to parse are different facts.
  let inject: readonly string[] = [];
  if (serverEntryRaw !== null) {
    const src = sourceOf(normalizeEntry(serverEntryRaw));
    if (src === null) {
      notes.push("读不到服务端入口源码（" + serverEntryRaw + "），inject 清单未能读取");
    } else {
      const found = extractInject(src);
      inject = found.inject;
      if (found.indeterminate) notes.push("服务端入口里没有静态 inject 字面量，inject 清单未能确定");
    }
  } else {
    notes.push("包没有服务端入口（main / exports['.'] 都缺），只可能是纯客户端插件");
  }

  const facts: DshPackageFacts = {
    name: name === null ? "" : name,
    version: version === null ? "" : version,
    main: main,
    serverEntry: serverEntryRaw === null ? null : normalizeEntry(serverEntryRaw),
    clientEntry: clientEntryRaw === null ? null : normalizeEntry(clientEntryRaw),
    patch: patch,
    client: clientBlock,
    compatibility: releases === null ? null : compatOut,
    peerDependencies: peerOut,
    nodeRange: nodeRange,
    inject: inject,
    ownchat: ownchat,
  };

  // ── Build the manifest ──
  const half = ownchat !== null && ownchat.half !== undefined ? ownchat.half : "server";
  const chosenEntry = half === "client" ? facts.clientEntry : facts.serverEntry;
  if (chosenEntry === null) {
    errors.push(
      half === "client"
        ? "ownchat.half=client 但包没有 exports['./client']"
        : "包没有服务端入口；若这是纯客户端插件，包需声明 ownchat.half=\"client\"",
    );
  }
  // Our id rule is stricter than npm's: lowercase start, [a-z0-9._-], ≤40 chars. npm allows scopes
  // and uppercase, so a scoped package always needs renaming — say so instead of emitting an id the
  // gate will reject with a less obvious message. `ownchat.id` is the explicit override.
  let id = name === null ? "" : name;
  if (ownchat !== null && ownchat.id !== undefined) {
    id = ownchat.id;
  } else if (/^@/.test(id)) {
    const tail = id.slice(id.indexOf("/") + 1);
    notes.push("包名是 scoped（" + id + "），已取斜杠后的 " + JSON.stringify(tail) + " 作为 id；要别的 id 请在包内写 ownchat.id");
    id = tail;
  }
  if (id !== "" && !/^[a-z][a-z0-9._-]{0,39}$/.test(id)) {
    errors.push("id " + JSON.stringify(id) + " 不是合法 bundle id（1~40 位小写字母开头的 [a-z0-9._-]）；在包内 ownchat.id 指定一个");
  }
  if (version !== null && !/^\d+\.\d+\.\d+$/.test(version)) {
    errors.push("version " + JSON.stringify(version) + " 不是 x.y.z（预发布标签会让闸拒绝，需在发布时去掉）");
  }

  let manifest: DshManifest | null = null;
  if (errors.length === 0 && id !== "" && version !== null && chosenEntry !== null) {
    // Format: our two values are "module" and "classic". A DSH server half is always ESM (the
    // package that motivated this file is `"type": "module"` and uses `export`). A client half is a
    // self-contained IIFE registering through DSH's module loader — classic by construction.
    const format: BundleEntryFormat = half === "client" ? "classic" : "module";
    manifest = {
      id: id,
      version: version,
      entry: chosenEntry,
      format: format,
      // Empty is the honest value when the package says nothing about our capability system: the
      // gate reads an empty request as "grants nothing", so a translated package cannot acquire a
      // host capability by translation alone.
      capabilities: ownchat !== null && ownchat.capabilities !== undefined ? ownchat.capabilities.slice() : [],
      slots: ownchat !== null && ownchat.slots !== undefined ? ownchat.slots.slice() : [],
      trust: deriveTrust(ownchat),
    };
    if (manifest.capabilities.length === 0) {
      notes.push("capabilities 为空：包没有自己声明需要哪一项宿主能力（空 = 不申请任何能力，不是全给）");
    }
    if (manifest.slots.length === 0) {
      notes.push("slots 为空：包没有声明 DOM 挂载点");
    }
    if (manifest.trust === "unsigned") {
      notes.push('trust=unsigned：未签名包当前不予准入。要让它在我们的宿主里跑，需要甲方明确标 ownchat.trust="core" 并进内置白名单，或者走我们的签名流程');
    }
  }

  return { facts: facts, manifest: manifest, notes: notes, errors: errors };
}

function emptyFacts(): DshPackageFacts {
  return {
    name: "",
    version: "",
    main: null,
    serverEntry: null,
    clientEntry: null,
    patch: null,
    client: null,
    compatibility: null,
    peerDependencies: {},
    nodeRange: null,
    inject: [],
    ownchat: null,
  };
}

/**
 * Report which injected host services our host can satisfy.
 *
 * `hostServices` is the caller's list of service names it actually provides. This is the function
 * that turns "compatible" into a measurement: for dsh-pet the answer is currently
 * `webServer ✗, agentDefaultModel ✗, credentials ✗, llm ✗, commands ✗, connection ✗` — six gaps,
 * each of which is a concrete piece of work rather than a vague "not compatible".
 */
export function diffInject(facts: DshPackageFacts, hostServices: readonly string[]): InjectGap[] {
  const have = new Set(hostServices);
  return facts.inject.map((service) => ({ service: service, satisfied: have.has(service) }));
}

/** One-line human summary — the string a status panel would show. */
export function summarize(analysis: DshAnalysis, gaps: readonly InjectGap[]): string {
  const f = analysis.facts;
  if (analysis.errors.length > 0) return f.name + " 无法转换：" + analysis.errors.join("；");
  const missing = gaps.filter((g) => !g.satisfied).map((g) => g.service);
  const parts = [
    f.name + "@" + f.version,
    analysis.manifest === null ? "无可生成清单" : "清单就绪（" + analysis.manifest.entry + "）",
    gaps.length === 0 ? "不注入任何宿主服务" : "注入 " + gaps.length + " 项，缺 " + missing.length + " 项",
  ];
  if (missing.length > 0) parts.push("缺口：" + missing.join(", "));
  return parts.join(" · ");
}
