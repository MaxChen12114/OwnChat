// src-tauri/scripts/stage-host.mjs — stage the in-app host runtime + the bundled page before a build.
//
// Why staging exists: the desktop shell loads a *fixed origin* (the bundled page) and spawns a Node
// sidecar from inside the installed app. Both need a snapshot of this repo that does not depend on
// the checkout still being there:
//   src-tauri/host/runtime/public/   the deployed page tree (frontendDist) AND the static tree the
//                                    sidecar serves before any update; identical bytes to the site
//   src-tauri/host/runtime/server/   server/local.mjs (the `host` entry in services.rs)
//   src-tauri/host/runtime/src/      src/worker.ts + prompts + model tables
//   src-tauri/host/runtime/core/     shared TS imported by the Worker and the plugin host
//   src-tauri/host/runtime/services/ the gateway + plugin host the sidecar imports
//   src-tauri/host/runtime/lib/      shared helpers those trees import
//   src-tauri/host/runtime/migrations/   the unified schema the sidecar applies
//   src-tauri/host/runtime/scripts/  gen-prompts.mjs, used only if the generated registries are absent
//
// The `core/ services/ lib/` trees are copied because the Worker and the Node plugin host are
// TypeScript since the 2026-11-30 migration (Node 24 strips the types at import). Staging only
// `src/` produced a sidecar that could not import `../src/worker.ts` (it reaches
// ../../core/card-spec.ts and ../../services/gateway/*.ts) — a packaged host that failed at boot.
//
// `/config.js` is the one file the worker generates rather than ships. In the browser it is a route;
// on the fixed origin there is no worker in front of the page, so it is rendered here by asking
// src/worker.ts itself (one source of truth — a copied model table would drift silently).
//
// Runs as tauri.conf.json's beforeDevCommand/beforeBuildCommand (cwd = src-tauri). Safe to run by
// hand: `node tooling/scripts/stage-host.mjs` from src-tauri, or `node src-tauri/scripts/stage-host.mjs`.
//
// Node floor for this script: whatever the Tauri CI uses (20+). It never imports node:sqlite itself;
// the worker import only needs Web-standard Request/Response, available since Node 18.
import fs from "node:fs";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";
import { generateManifestFromDir } from "../../tooling/l0/ui-manifest.mjs";
import { loadUiBundleConfig, resolveMinHost, resolveUiSource, serializeManifest } from "../../server/ui-manifest.mjs";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TAURI_ROOT = path.resolve(HERE, "..");
const ROOT = path.resolve(TAURI_ROOT, "..");
const OUT = path.join(TAURI_ROOT, "host", "runtime");

const COPY_DIRS = ["server", "src", "core", "services", "lib", "public", "migrations"];

function die(message) {
  console.error(`[stage-host] ✗ ${message}`);
  process.exit(1);
}

/**
 * public/ is generated (nothing under it is tracked except the two registered boundaries), so the
 * snapshot is only meaningful after the one materialisation entry has run. Always rebuild here:
 * this script also runs before `cargo tauri dev`, where a stale page tree is the normal failure.
 */
function ensurePublicArtifacts() {
  const prepare = path.join(ROOT, "tooling", "l0", "prepare.mjs");
  if (!fs.existsSync(prepare)) die("missing tooling/l0/prepare.mjs (public/ cannot be materialised)");
  console.log("[stage-host] materialising public artifacts (tooling/l0/prepare.mjs)");
  const r = spawnSync(process.execPath, [prepare], {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (r.status !== 0) die("tooling/l0/prepare.mjs failed");
}

/** Run one build step from the repo root and fail loud with its name. */
function runBuildStep(label, rel, args) {
  console.log(`[stage-host] ${label}`);
  const r = spawnSync(process.execPath, [path.join(ROOT, rel), ...args], {
    cwd: ROOT,
    stdio: "inherit",
    env: process.env,
  });
  if (r.status !== 0) die(`${label} failed (exit ${r.status})`);
}

/**
 * Build the SAME tree Cloudflare deploys (prod overlay → minified boot line → merged dist) and use
 * it as the installer page. The seed optimization depends on this: if the installer kept the
 * uncompressed dev tree while the site serves the compressed one, their content hashes would never
 * match and every first launch would download the whole UI again.
 */
function buildDeployTree() {
  runBuildStep("production script overlay (tooling/l0/prod.mjs)", "tooling/l0/prod.mjs", ["--write"]);
  runBuildStep("minified boot line (tooling/l0/build.mjs)", "tooling/l0/build.mjs", ["--minify", "--write"]);
  // A private output directory: `build/dist/public` belongs to the deploy chain and may be in use by
  // a concurrent wrangler run on a shared checkout. dist.mjs --out produces the same bytes.
  const out = path.join(ROOT, "build", "stage", "public");
  runBuildStep("merged deploy tree (tooling/l0/dist.mjs)", "tooling/l0/dist.mjs", ["--out", out]);
  if (!fs.existsSync(out)) die(`missing deploy tree: ${out}`);
  return out;
}

/** Copy one tree with a filter; never ship a developer's .dev.vars or a stale local data dir. */
function copyTree(fromAbs, toAbs) {
  if (!fs.existsSync(fromAbs)) die(`missing source directory: ${fromAbs}`);
  fs.cpSync(fromAbs, toAbs, {
    recursive: true,
    dereference: true,
    filter: (src) => {
      const base = path.basename(src).toLowerCase();
      if (base === ".dev.vars" || base === ".local-data" || base === "node_modules" || base === ".git") return false;
      if (base.endsWith(".log") && base.startsWith("host")) return false;
      return true;
    },
  });
}

/** Ask the worker for its own /config.js body and write it as a static file for the fixed origin. */
async function writeConfigJs() {
  // The Worker entry is TypeScript since the 2026-11-30 migration; Node 24 strips the types on
  // import, so staging reads the same file wrangler deploys (no copied JS twin to drift).
  const workerUrl = pathToFileURL(path.join(OUT, "src", "worker.ts")).href;
  let body;
  try {
    const mod = await import(workerUrl);
    const handler = mod.default;
    if (!handler || typeof handler.fetch !== "function") die("src/worker.ts has no fetch handler");
    const res = await handler.fetch(new Request("http://stage.local/config.js"), {}, { waitUntil() {} });
    if (res.status !== 200) die(`/config.js answered ${res.status}`);
    body = await res.text();
  } catch (e) {
    die(`could not render /config.js: ${(e && e.stack) || e}`);
  }
  if (!body || !body.includes("APP_CTX_EXACT") || !body.includes("APP_MODELS_FREE")) {
    die("/config.js body looks incomplete (APP_CTX_EXACT / APP_MODELS_FREE missing)");
  }
  const target = path.join(OUT, "public", "config.js");
  fs.writeFileSync(target, body, "utf8");
  return body.length;
}

async function main() {
  ensurePublicArtifacts();
  const deployTree = buildDeployTree();

  // Full rebuild of the staged tree: a file deleted in the repo must not survive in the installer.
  fs.rmSync(path.join(TAURI_ROOT, "host"), { recursive: true, force: true });
  fs.mkdirSync(OUT, { recursive: true });
  for (const rel of COPY_DIRS) copyTree(path.join(ROOT, rel), path.join(OUT, rel));
  // The page is the deployed tree, not the uncompressed dev tree: identical bytes on both sides is
  // what makes the seed version equal the remote version on first launch.
  copyTree(deployTree, path.join(OUT, "public"));
  // A manifest left in build/dist by a deploy build describes bytes that are not this snapshot's
  // concern and must not be served as if it were. The remote copy is the only manifest.
  for (const stale of ["ui-manifest.json", "ui-manifest.json.sig"]) {
    fs.rmSync(path.join(OUT, "public", stale), { force: true });
  }
  // The runtime fallback keeps its published path: host/runtime/scripts/gen-prompts.mjs.
  fs.mkdirSync(path.join(OUT, "server"), { recursive: true });
  fs.mkdirSync(path.join(OUT, "scripts"), { recursive: true });
  fs.copyFileSync(path.join(ROOT, "tooling", "scripts", "gen-prompts.mjs"), path.join(OUT, "scripts", "gen-prompts.mjs"));

  // Node decides .js is ESM by syntax detection, but only for recent runtimes; a staged
  // package.json with "type":"module" makes the host independent of that heuristic.
  fs.writeFileSync(
    path.join(OUT, "package.json"),
    JSON.stringify({ name: "ownchat-host-runtime", private: true, type: "module" }, null, 2) + "\n",
    "utf8",
  );

  const configBytes = await writeConfigJs();

  // ── Downloadable UI seed + host facts ────────────────────────────────────────────────────────
  //
  // The installer still ships a complete page (offline first launch). The sidecar adopts it as the
  // "seed" version without downloading when the remote build has the same content hash, so both
  // sides must derive the manifest from the SAME staged tree with the SAME contract module.
  // host-info.json is the runtime echo of tauri.conf.json (version + updater pubkey): the sidecar
  // must not read the app source tree, and this keeps tauri.conf.json the only authority.
  const uiConfig = loadUiBundleConfig(ROOT);
  const tauriConf = JSON.parse(fs.readFileSync(path.join(TAURI_ROOT, "tauri.conf.json"), "utf8"));
  const minHost = resolveMinHost(uiConfig, TAURI_ROOT);
  const seed = await generateManifestFromDir(path.join(OUT, "public"), {
    entry: uiConfig.entry,
    minHost,
    exclude: uiConfig.exclude,
  });
  fs.writeFileSync(path.join(OUT, "ui-seed.json"), serializeManifest(seed), "utf8");
  // Channel facts are resolved once at build time from ui-bundle.config.json (site|release) and
  // tauri.conf.json (the repository that owns the `ui` release). The sidecar must not guess a domain.
  // A self-hoster whose updater endpoint is not a GitHub release feed still gets a working app: the
  // bundled page keeps serving and the sidecar reports why UI updates are disabled (loud warning,
  // not a build failure — the installable app does not depend on the remote UI).
  let uiSource = null;
  let uiSourceError = null;
  try {
    uiSource = resolveUiSource(uiConfig, TAURI_ROOT);
  } catch (e) {
    uiSourceError = (e && e.message) || String(e);
    console.warn(`[stage-host] ⚠ UI 渠道未解析，桌面端只使用随包页面：${uiSourceError}`);
  }
  fs.writeFileSync(
    path.join(OUT, "host-info.json"),
    JSON.stringify({
      schema: 2,
      version: String(tauriConf.version || ""),
      pubkey: String((tauriConf.plugins && tauriConf.plugins.updater && tauriConf.plugins.updater.pubkey) || ""),
      uiSource,
      uiSourceError,
    }, null, 2) + "\n",
    "utf8",
  );
  // The sidecar reads its contract from the same file the build used (fixed name, no second copy).
  fs.copyFileSync(path.join(ROOT, "ui-bundle.config.json"), path.join(OUT, "ui-bundle.config.json"));

  const files = fs.readdirSync(OUT).sort();
  console.log(`[stage-host] staged ${path.relative(ROOT, OUT)} (${files.join(", ")})`);
  console.log(`[stage-host] frontendDist = host/runtime/public (config.js ${configBytes} bytes)`);
  console.log(`[stage-host] ui seed = ${seed.version} (${seed.files.length} files, minHost ${seed.minHost}); host ${tauriConf.version}`);
  console.log(`[stage-host] ui channel = ${uiSource ? uiSource.source : `disabled (${uiSourceError})`}${uiSource && uiSource.siteBase ? ` (${uiSource.siteBase})` : ""}${uiSource ? `; manifest ${uiSource.manifestUrl}` : ""}`);
  console.log("[stage-host] next: cargo/tauri build picks this up; serve it with `node host/runtime/server/local.mjs`");
}

main().catch((e) => die((e && e.stack) || e));
