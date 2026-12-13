// tooling/l0/plugins-manifest.mjs — 外挂插件包的构建期守门与索引生成
//
// 目录即插件：public/plugins/<id>/{manifest.json, plugin.json, entry.*}。运行时加载器只认
// public/plugins/index.json 里的 id 白名单（信任闸的 builtinIds 也来自它），所以索引必须由
// 构建期从磁盘重新生成，不能手写——手写一份白名单等于把"谁可以执行代码"交给一次手滑。
//
// 这里做三件事，任何一件失败都退出非零：
//   1) 用 core/trust-gate.ts 逐包过闸（7 字段、入口路径、core 白名单）；
//   2) 校验 plugin.json 的产品字段与声明式渠道块（id 对齐目录、端点只允许 http(s)）；
//   3) --write 生成/刷新 index.json，--check 逐字节比对（防止索引漂移）。
//
// 用法：node tooling/l0/plugins-manifest.mjs [--write|--check]
// Node 22.18+ 可直接 import .ts（类型剥离）；更老的 Node 会明确失败，而不是跳过守门。

import fs from "node:fs";
import path from "node:path";
// The Ed25519 port core/trust-gate.ts needs. The gate cannot import node:crypto itself (it is also
// emitted into the page), so every build-time ctx carries this explicitly.
import { nodeCryptoPort } from "../trust/node-crypto-port.mjs";

const ROOT = path.resolve(import.meta.dirname, "../..");
const PLUGIN_DIR = path.join(ROOT, "public", "plugins");
const INDEX_FILE = path.join(PLUGIN_DIR, "index.json");
const ID_RE = /^[a-z][a-z0-9._-]{0,39}$/;

const trustGate = await import(new URL("../../core/trust-gate.ts", import.meta.url).href);
const capability = await import(new URL("../../core/capability.ts", import.meta.url).href);
const slotRegistry = await import(new URL("../../core/slot-registry.ts", import.meta.url).href);

function readJson(file, label) {
  let raw;
  try {
    raw = fs.readFileSync(file, "utf8");
  } catch (e) {
    throw new Error(label + " 读不到：" + e.message);
  }
  try {
    return JSON.parse(raw);
  } catch (e) {
    throw new Error(label + " 不是合法 JSON：" + e.message);
  }
}

function isRecord(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Channel block: declarative only. No fingerprint / session / bypass fields are accepted. */
function validateChannel(channel, where) {
  if (!isRecord(channel)) throw new Error(where + " 的 channel 必须是对象");
  const id = String(channel.id || "").trim();
  if (!ID_RE.test(id)) throw new Error(where + " 的 channel.id 非法：" + JSON.stringify(channel.id));
  if (typeof channel.name !== "string" || !channel.name.trim()) throw new Error(where + " 的 channel.name 不能为空");
  const endpoint = String(channel.endpoint || "").trim();
  if (!/^https?:\/\//i.test(endpoint)) throw new Error(where + " 的 channel.endpoint 必须是 http(s) 地址");
  if (channel.protocol !== undefined && channel.protocol !== "openai") {
    throw new Error(where + " 的 channel.protocol 目前只支持 openai");
  }
  if (channel.model !== undefined && typeof channel.model !== "string") throw new Error(where + " 的 channel.model 必须是字符串");
  if (channel.models !== undefined && !Array.isArray(channel.models)) throw new Error(where + " 的 channel.models 必须是数组");
  const forbidden = ["headers", "userAgent", "session", "fingerprint", "bypass"];
  for (const key of forbidden) {
    if (channel[key] !== undefined) throw new Error(where + " 的 channel 不允许字段 " + key + "（渠道插件不做指纹/绕过）");
  }
  return {
    id,
    name: channel.name.trim(),
    endpoint,
    protocol: "openai",
    model: typeof channel.model === "string" ? channel.model.trim() : "",
    models: Array.isArray(channel.models) ? channel.models : [],
    supportsThinking: !!channel.supportsThinking,
    thinkingStyle: typeof channel.thinkingStyle === "string" ? channel.thinkingStyle : "none",
    needsReasoningHistory: !!channel.needsReasoningHistory,
  };
}

function validatePackage(root, name, builtinIds) {
  const dir = path.join(root, "public", "plugins", name);
  const manifestFile = path.join(dir, "manifest.json");
  const metaFile = path.join(dir, "plugin.json");
  const manifest = readJson(manifestFile, "public/plugins/" + name + "/manifest.json");
  if (!isRecord(manifest) || manifest.id !== name) {
    throw new Error("public/plugins/" + name + "/manifest.json 的 id 必须与目录同名");
  }
  const verdict = trustGate.evaluateBundle(manifest, {
    capabilities: [],
    capabilityIds: capability.CAPABILITY_IDS,
    slots: slotRegistry.SLOT_SPECS,
    builtinIds,
    // Ed25519 primitives. A plugin declaring trust:"signed" needs a real verifier; without this
    // the gate denies with TRUST_UNVERIFIED (fail-closed), which would look like a package bug.
    crypto: nodeCryptoPort,
  });
  if (!verdict.allow) {
    const first = verdict.errors[0];
    throw new Error(
      "public/plugins/" + name + " 未过信任闸：" +
      verdict.errors.map((e) => e.code + "@" + e.field + " " + e.message).join("；") ||
      (first && first.message) || "未知原因",
    );
  }
  const entryPath = path.join(dir, String(manifest.entry));
  if (!fs.existsSync(entryPath)) throw new Error("public/plugins/" + name + " 的入口不存在：" + manifest.entry);
  const source = fs.readFileSync(entryPath, "utf8");
  if (manifest.format === "module" && !/(^|\n)\s*export[\s{]/.test(source)) {
    throw new Error("public/plugins/" + name + " 声明 module 但入口没有 export");
  }
  if (manifest.format === "classic" && source.indexOf("ownchatPluginExports") < 0) {
    throw new Error("public/plugins/" + name + " 声明 classic 但入口没有交回 window.ownchatPluginExports");
  }

  const meta = readJson(metaFile, "public/plugins/" + name + "/plugin.json");
  if (!isRecord(meta) || meta.id !== name) throw new Error("public/plugins/" + name + "/plugin.json 的 id 必须与目录同名");
  if (typeof meta.name !== "string" || !meta.name.trim()) throw new Error("public/plugins/" + name + "/plugin.json 缺 name");
  if (meta.defaultEnabled !== undefined && typeof meta.defaultEnabled !== "boolean") {
    throw new Error("public/plugins/" + name + "/plugin.json 的 defaultEnabled 必须是布尔值");
  }
  if (meta.channel !== undefined) validateChannel(meta.channel, "public/plugins/" + name + "/plugin.json");
  return manifest;
}

export function scanPlugins(root = ROOT) {
  const dir = path.join(root, "public", "plugins");
  let names = [];
  try {
    names = fs.readdirSync(dir, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
  } catch (e) {
    throw new Error("public/plugins 目录不存在");
  }
  if (!names.length) throw new Error("public/plugins 下没有任何插件包");
  // First pass validates ids only: the gate's core tier needs the complete whitelist before it can
  // judge any single package, and a package id typo must not quietly shrink that whitelist.
  const ids = [];
  for (const name of names) {
    const manifest = readJson(path.join(dir, name, "manifest.json"), "public/plugins/" + name + "/manifest.json");
    if (!isRecord(manifest) || manifest.id !== name) throw new Error("public/plugins/" + name + "/manifest.json 的 id 必须与目录同名");
    ids.push(name);
  }
  return names.map((name) => validatePackage(root, name, ids));
}

/** Stable index payload: exactly the 7 manifest fields per package, sorted by id. */
export function renderIndex(manifests) {
  const plugins = manifests
    .slice()
    .sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    .map((m) => ({
      id: m.id,
      version: m.version,
      entry: m.entry,
      format: m.format,
      capabilities: m.capabilities.slice(),
      slots: m.slots.slice(),
      trust: m.trust,
    }));
  return JSON.stringify({ v: 1, plugins }, null, 2) + "\n";
}

function main() {
  const flags = new Set(process.argv.slice(2));
  let manifests;
  try {
    manifests = scanPlugins(ROOT);
  } catch (e) {
    console.error("✗ " + e.message);
    process.exit(1);
  }
  const rendered = renderIndex(manifests);
  if (flags.has("--write")) {
    fs.writeFileSync(INDEX_FILE, rendered, "utf8");
    console.log("[tooling/l0/plugins] 写入 public/plugins/index.json（" + manifests.length + " 个包：" + manifests.map((m) => m.id).join(", ") + "）");
    return;
  }
  if (flags.has("--check")) {
    let current = "";
    try { current = fs.readFileSync(INDEX_FILE, "utf8"); } catch (e) { current = ""; }
    if (current !== rendered) {
      console.error("✗ public/plugins/index.json 与磁盘插件包不一致，请运行 node tooling/l0/plugins-manifest.mjs --write");
      process.exit(1);
    }
    console.log("[tooling/l0/plugins] " + manifests.length + " 个插件包通过信任闸，index.json 已对齐 ✓");
    return;
  }
  console.log("[tooling/l0/plugins] " + manifests.length + " 个插件包通过信任闸（未写索引；用 --write / --check）");
}

if (process.argv[1] && path.resolve(process.argv[1]) === path.resolve(import.meta.filename)) main();
