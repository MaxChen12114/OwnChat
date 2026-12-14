// tooling/scripts/smoke-windows.mjs — 真实装机首启 smoke（GitHub Actions windows-latest）
// ─────────────────────────────────────────────────────────────────────────────
// 目的：本机没有 Windows VM，安装包「能不能装、能不能起、首启链路通不通」只能在一台干净的
// Windows 上自动验证。这个脚本把整条链路跑成一条命令：
//
//   1) 静默安装刚构建的 NSIS 安装包（/S），定位装出来的 OwnChat.exe
//   2) 以 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=9222 启动 App
//   3) 等 127.0.0.1:8787/__ui/status 可访问（App 内置 Node sidecar），打印并落盘 status JSON
//   4) 用 CDP 找到页面 target，Runtime.evaluate 检查：
//        · location.href（下载版 = http://127.0.0.1:8787/；seed 兜底页 = tauri origin）
//        · window.__OWNCHAT_DESKTOP__ === true
//        · window.hostApi 存在，hostApi.has(<契约>) 至少一个为真
//        · hostApi.service("tauriSvc") 存在，真正 invoke("ping") 能拿到 "pong"
//        · 预期 DOM（#app 或 #composer）
//   5) Page.captureScreenshot 存 PNG，连同 host.log / status.json / CDP 结果一起作为 evidence
//
// 判定口径（与 ui-bundle 的 /__ui/status 对齐）：
//   · status.ready 必须为 true —— 有下载版（source=store）或随包 seed（source=seed）都算正常；
//     testN 构建停在 seed 是**预期可能**，不是失败。
//   · status.downloaded === true  → 页面必须在 127.0.0.1:8787；
//     否则                       → 页面必须留在 tauri origin（seed 兜底）。
//   · 闸门一直停在 splash（__ownchatSplash 不消失）视为失败：说明 status/update 链路卡死。
//
// 失败一律 exit 1（build 链的一部分，不允许「只打印不判红」），并在 stdout 用
// `✗ <failure-kind>: <人话原因>` 打出清晰原因；能拿到的证据照样落盘。
//
// 用法：node tooling/scripts/smoke-windows.mjs --installer <setup.exe> --out <evidence-dir>
// 仅 Windows 有意义；其他平台直接报错退出（CI 只在 windows-latest 调用）。
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawn, spawnSync } from "node:child_process";

// ── 参数与输出目录 ──────────────────────────────────────────────────────────
function parseArgs(argv) {
  const out = { installer: "", out: path.join(process.cwd(), "_out", "smoke-windows") };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--installer") out.installer = argv[++i] || "";
    else if (a.startsWith("--installer=")) out.installer = a.slice("--installer=".length);
    else if (a === "--out") out.out = argv[++i] || out.out;
    else if (a.startsWith("--out=")) out.out = a.slice("--out=".length);
    else if (a === "--help" || a === "-h") out.help = true;
    else throw new Error(`未知参数：${a}`);
  }
  return out;
}

const args = (() => {
  try {
    return parseArgs(process.argv.slice(2));
  } catch (e) {
    console.error(`✗ usage: ${e.message}`);
    process.exit(1);
  }
})();

if (args.help || !args.installer) {
  console.error("usage: node tooling/scripts/smoke-windows.mjs --installer <path-to-*-setup.exe> [--out <dir>]");
  process.exit(args.help ? 0 : 1);
}

const OUT = path.resolve(args.out);
fs.mkdirSync(OUT, { recursive: true });
const LOG_FILE = path.join(OUT, "smoke.log");
fs.writeFileSync(LOG_FILE, "");

const evidence = {
  schema: 1,
  startedAt: new Date().toISOString(),
  platform: process.platform,
  installer: path.resolve(args.installer),
  installerBytes: null,
  install: null,
  appPid: null,
  statusUrl: "http://127.0.0.1:8787/__ui/status",
  cdpUrl: "http://127.0.0.1:9222/json",
  status: null,
  statusAfterSettle: null,
  page: null,
  checks: [],
  screenshot: null,
  hostLog: null,
  failure: null,
};

function log(msg) {
  const line = String(msg);
  console.log(line);
  try {
    fs.appendFileSync(LOG_FILE, line + "\n");
  } catch (e) {
    /* the console copy is what the CI log needs */
  }
}

function writeJson(name, value) {
  try {
    fs.writeFileSync(path.join(OUT, name), JSON.stringify(value, null, 2) + "\n");
  } catch (e) {
    log(`! 写 ${name} 失败：${e.message}`);
  }
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function tail(text, lines = 40) {
  return String(text || "")
    .trim()
    .split(/\r?\n/)
    .slice(-lines)
    .join("\n");
}

// ── 进程与命令行助手 ────────────────────────────────────────────────────────
function run(cmd, cmdArgs, opts = {}) {
  const r = spawnSync(cmd, cmdArgs, { encoding: "utf8", timeout: opts.timeout || 300000, windowsHide: true });
  return {
    status: r.status,
    stdout: r.stdout || "",
    stderr: r.stderr || "",
    error: r.error ? String(r.error.message || r.error) : null,
  };
}

function appAlive(pid) {
  if (!pid) return false;
  try {
    process.kill(pid, 0);
    return true;
  } catch (e) {
    return e && e.code === "EPERM";
  }
}

function killApp(pid) {
  if (pid) {
    const r = run("taskkill", ["/PID", String(pid), "/T", "/F"], { timeout: 30000 });
    if (r.status !== 0) log(`! taskkill /PID ${pid} 返回 ${r.status}（进程可能已退出）`);
  }
  // 兜底：同名进程（单实例 plugin 不会留下多个，但安装后可能有一个已在前台的实例）
  run("taskkill", ["/IM", "OwnChat.exe", "/T", "/F"], { timeout: 30000 });
}

// ── HTTP / CDP 基础 ─────────────────────────────────────────────────────────
async function fetchJson(url, ms = 3000) {
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), ms);
  try {
    const res = await fetch(url, { signal: ac.signal, cache: "no-store" });
    const text = await res.text();
    let json = null;
    try {
      json = JSON.parse(text);
    } catch (e) {
      throw new Error(`非 JSON 响应（HTTP ${res.status}）：${text.slice(0, 200)}`);
    }
    return { status: res.status, json };
  } finally {
    clearTimeout(timer);
  }
}

function connectWebSocket(wsUrl, ms = 15000) {
  if (typeof WebSocket === "undefined") return Promise.reject(new Error("当前 Node 没有全局 WebSocket"));
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(wsUrl);
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch (e) {}
      reject(new Error(`WebSocket 连接超时：${wsUrl}`));
    }, ms);
    ws.addEventListener("open", () => {
      clearTimeout(timer);
      resolve(ws);
    });
    ws.addEventListener("error", () => {
      clearTimeout(timer);
      reject(new Error(`WebSocket 连接失败：${wsUrl}`));
    });
  });
}

function cdpClient(ws) {
  let seq = 0;
  const pending = new Map();
  ws.addEventListener("message", (ev) => {
    let msg;
    try {
      msg = JSON.parse(typeof ev.data === "string" ? ev.data : String(ev.data));
    } catch (e) {
      return;
    }
    if (msg.id && pending.has(msg.id)) {
      const p = pending.get(msg.id);
      pending.delete(msg.id);
      if (msg.error) p.reject(new Error(`${msg.error.message || "CDP error"}${msg.error.code ? ` (${msg.error.code})` : ""}`));
      else p.resolve(msg.result);
    }
  });
  return function send(method, params = {}, ms = 15000) {
    const id = ++seq;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(new Error(`CDP ${method} 超时（${ms}ms）`));
      }, ms);
      pending.set(id, {
        resolve: (v) => {
          clearTimeout(timer);
          resolve(v);
        },
        reject: (e) => {
          clearTimeout(timer);
          reject(e);
        },
      });
      try {
        ws.send(JSON.stringify({ id, method, params }));
      } catch (e) {
        clearTimeout(timer);
        pending.delete(id);
        reject(e);
      }
    });
  };
}

// ── 数据目录 / host.log 定位 ─────────────────────────────────────────────────
function candidateDataDirs() {
  const home = process.env.USERPROFILE || os.homedir();
  const dirs = [
    path.join(home, "Documents", "OwnChat"),
    path.join(home, "OneDrive", "Documents", "OwnChat"),
    path.join(process.env.LOCALAPPDATA || "", "OwnChat"),
    path.join(process.env.APPDATA || "", "OwnChat"),
  ];
  // Documents 被 OneDrive 重定向到本地化目录时，浅扫一层 <home>/*/OwnChat。
  try {
    for (const e of fs.readdirSync(home, { withFileTypes: true })) {
      if (!e.isDirectory()) continue;
      dirs.push(path.join(home, e.name, "OwnChat"));
    }
  } catch (e) {}
  return [...new Set(dirs.filter(Boolean))];
}

function findHostLog() {
  for (const dir of candidateDataDirs()) {
    const p = path.join(dir, "host.log");
    try {
      if (fs.statSync(p).isFile()) return p;
    } catch (e) {}
  }
  return null;
}

function copyHostLog() {
  const src = findHostLog();
  if (!src) {
    evidence.hostLog = { found: false, searched: candidateDataDirs() };
    log("! 没有找到 host.log（sidecar 可能从未启动）");
    return null;
  }
  const dst = path.join(OUT, "host.log");
  try {
    fs.copyFileSync(src, dst);
    const text = fs.readFileSync(src, "utf8");
    evidence.hostLog = { found: true, source: src, bytes: fs.statSync(src).size, tail: tail(text) };
    log(`host.log: ${src} (${evidence.hostLog.bytes} bytes)`);
    log("── host.log 尾部 ──");
    log(evidence.hostLog.tail || "(空)");
    return src;
  } catch (e) {
    evidence.hostLog = { found: true, source: src, error: String(e.message || e) };
    return src;
  }
}

// ── 安装 ────────────────────────────────────────────────────────────────────
function silentInstall(installer) {
  // NSIS：/S = 静默，currentUser 模式（Tauri 默认）不需要管理员。
  const cmd = [
    "$ErrorActionPreference='Stop'",
    `$p = Start-Process -FilePath '${installer.replace(/'/g, "''")}' -ArgumentList '/S' -Wait -PassThru`,
    "exit $p.ExitCode",
  ].join("; ");
  log(`[install] 静默安装：${installer}`);
  const r = run("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { timeout: 600000 });
  log(`[install] powershell 退出码 ${r.status}${r.error ? `（${r.error}）` : ""}`);
  if (r.stdout.trim()) log(r.stdout.trim());
  if (r.stderr.trim()) log(r.stderr.trim());
  return r;
}

function listTree(dir, depth = 2, maxEntries = 80) {
  const lines = [];
  const walk = (d, level) => {
    if (level > depth || lines.length >= maxEntries) return;
    let entries;
    try {
      entries = fs.readdirSync(d, { withFileTypes: true });
    } catch (e) {
      lines.push(`${"  ".repeat(level)}<无法读取：${e.code || e.message}>`);
      return;
    }
    for (const e of entries) {
      if (lines.length >= maxEntries) return;
      lines.push(`${"  ".repeat(level)}${e.name}${e.isDirectory() ? "/" : ""}`);
      if (e.isDirectory()) walk(path.join(d, e.name), level + 1);
    }
  };
  lines.push(`${dir}/`);
  walk(dir, 1);
  return lines.join("\n");
}

function uninstallRegistryLocations() {
  const cmd = [
    "$roots=@('HKCU:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall','HKLM:\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall')",
    "foreach($r in $roots){ Get-ChildItem $r -ErrorAction SilentlyContinue | ForEach-Object { $p=Get-ItemProperty $_.PSPath -ErrorAction SilentlyContinue; if($p -and $p.DisplayName -like '*OwnChat*' -and $p.InstallLocation){ Write-Output $p.InstallLocation } } }",
  ].join("; ");
  const r = run("powershell", ["-NoProfile", "-NonInteractive", "-Command", cmd], { timeout: 60000 });
  return r.stdout
    .split(/\r?\n/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function scanForExe(root, maxDepth, budget) {
  if (!root) return null;
  const queue = [{ dir: root, depth: 0 }];
  let seen = 0;
  while (queue.length && seen < budget) {
    const { dir, depth } = queue.shift();
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch (e) {
      continue;
    }
    for (const e of entries) {
      seen++;
      if (seen >= budget) break;
      const p = path.join(dir, e.name);
      if (e.isFile() && e.name.toLowerCase() === "ownchat.exe") return p;
      if (e.isDirectory() && depth < maxDepth && !/^(Windows|WinSxS|Microsoft|node_modules|\$Recycle\.Bin)$/i.test(e.name)) {
        queue.push({ dir: p, depth: depth + 1 });
      }
    }
  }
  return null;
}

function findAppExe() {
  const home = process.env.USERPROFILE || os.homedir();
  const candidates = [
    // Tauri NSIS 默认 installMode=currentUser → %LOCALAPPDATA%\<productName>
    path.join(process.env.LOCALAPPDATA || "", "OwnChat", "OwnChat.exe"),
    // perMachine / 手动选择目录的常见落点
    path.join(process.env.ProgramFiles || "C:\\Program Files", "OwnChat", "OwnChat.exe"),
    path.join(process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)", "OwnChat", "OwnChat.exe"),
    // 旧版/兜底
    path.join(process.env.APPDATA || "", "OwnChat", "OwnChat.exe"),
    path.join(home, "AppData", "Local", "OwnChat", "OwnChat.exe"),
  ];
  const tried = [];
  for (const c of [...new Set(candidates)].filter(Boolean)) {
    tried.push(c);
    try {
      if (fs.statSync(c).isFile()) return { exe: c, via: "candidate", tried };
    } catch (e) {}
  }
  // 卸载登记表里的 InstallLocation：安装目录被改过时仍能找回来。
  for (const loc of uninstallRegistryLocations()) {
    const p = path.join(loc, "OwnChat.exe");
    tried.push(`registry: ${p}`);
    try {
      if (fs.statSync(p).isFile()) return { exe: p, via: "registry", tried };
    } catch (e) {}
  }
  // 最后浅扫两个根（有预算上限，绝不扫全盘）。
  for (const [root, depth] of [
    [process.env.LOCALAPPDATA, 3],
    [process.env.ProgramFiles, 2],
  ]) {
    if (!root) continue;
    const hit = scanForExe(root, depth, 20000);
    tried.push(`scan: ${root} (depth ${depth})`);
    if (hit) return { exe: hit, via: "scan", tried };
  }
  return { exe: null, tried };
}

function fail(kind, message) {
  evidence.failure = { kind, message, at: new Date().toISOString() };
  log("");
  log(`✗ ${kind}: ${message}`);
  copyHostLog();
  // 页面已经探过时，把当时的页面快照/检查结果一并落盘；截图在断言之前就已尝试保存。
  if (evidence.page) {
    writeJson("cdp.json", {
      page: evidence.page,
      status: evidence.statusAfterSettle || evidence.status,
      ping: evidence.ping || null,
      checks: evidence.checks,
    });
  }
  writeJson("failure.json", evidence.failure);
  writeJson("evidence.json", evidence);
  if (evidence.appPid) killApp(evidence.appPid);
  process.exit(1);
}

// ── 页面探针表达式 ──────────────────────────────────────────────────────────
// 只读：不修改页面。约定键从现有的 hostApi 契约里挑（agentControl/reasoning/convStore/chatEvents
// 都是启动期无条件 provide 的），任何一个为真就证明契约注册表活着。
const PAGE_PROBE = `(() => {
  const href = String(location.href || "");
  const origin = String(location.origin || "");
  const gateRan = window.__ownchatUiGate === 1;
  const splash = !!document.getElementById("__ownchatSplash");
  const hasApi = typeof window.hostApi === "object" && window.hostApi !== null;
  let contract = null;
  if (hasApi && typeof window.hostApi.has === "function") {
    const keys = ["agentControl", "reasoning", "convStore", "chatEvents", "chatAppearance"];
    for (let i = 0; i < keys.length; i++) { if (window.hostApi.has(keys[i])) { contract = keys[i]; break; } }
  }
  let svc = null;
  try { svc = hasApi && typeof window.hostApi.service === "function" ? window.hostApi.service("tauriSvc") : null; } catch (e) { svc = null; }
  return {
    href: href,
    origin: origin,
    readyState: String(document.readyState || ""),
    title: String(document.title || ""),
    gateRan: gateRan,
    splash: splash,
    desktop: window.__OWNCHAT_DESKTOP__ === true,
    hostBase: String(window.__OWNCHAT_HOST_BASE__ || ""),
    hostApi: hasApi,
    contractKey: contract,
    tauriSvc: !!svc,
    tauriInvoke: !!(svc && typeof svc.invoke === "function"),
    tauriAvailable: !!(svc && typeof svc.available === "function" && svc.available()),
    tauriInternals: !!window.__TAURI_INTERNALS__,
    dom: !!(document.getElementById("app") || document.getElementById("composer")),
    appNode: !!document.getElementById("app"),
    composerNode: !!document.getElementById("composer")
  };
})()`;

const PING_EXPR = `(async () => {
  try {
    if (!window.hostApi || typeof window.hostApi.service !== "function") return { ok: false, error: "hostApi 缺失" };
    const svc = window.hostApi.service("tauriSvc");
    if (!svc || typeof svc.invoke !== "function") return { ok: false, error: "tauriSvc.invoke 缺失" };
    const value = await svc.invoke("ping");
    return { ok: value === "pong", value: String(value) };
  } catch (e) {
    return { ok: false, error: String((e && e.message) || e) };
  }
})()`;

const ON_DOWNLOADED = (href) => href.startsWith("http://127.0.0.1:8787");
const ON_SEED = (origin) => origin === "tauri://localhost" || /^https?:\/\/tauri\.localhost$/.test(origin);

function record(name, ok, detail) {
  evidence.checks.push({ name, ok: !!ok, detail: detail || "" });
  log(`${ok ? "✓" : "✗"} ${name}${detail ? " — " + detail : ""}`);
  return !!ok;
}

// ── 主流程 ──────────────────────────────────────────────────────────────────
async function main() {
  if (process.platform !== "win32") fail("unsupported-platform", `smoke 只在 Windows 上运行（当前 ${process.platform}）`);

  evidence.installerBytes = fs.existsSync(evidence.installer) ? fs.statSync(evidence.installer).size : null;
  if (!evidence.installerBytes) fail("installer-missing", `安装包不存在：${evidence.installer}`);
  log(`installer: ${evidence.installer} (${(evidence.installerBytes / 1024 / 1024).toFixed(1)} MB)`);

  // 1) 静默安装
  const inst = silentInstall(evidence.installer);
  if (inst.status !== 0) fail("install-failed", `静默安装退出码 ${inst.status}：${inst.stderr || inst.stdout || "(无输出)"}`);
  evidence.install = { exitCode: 0 };

  // 2) 定位 exe（找不到就打印安装目录结构后硬失败）
  const found = findAppExe();
  if (!found.exe) {
    const dirs = candidateDataDirs();
    const listing = dirs
      .filter((d) => fs.existsSync(d))
      .map((d) => listTree(d))
      .join("\n\n");
    evidence.install.tried = found.tried;
    evidence.install.listing = listing;
    writeJson("install.json", evidence.install);
    log("── 安装路径探测 ──");
    for (const t of found.tried) log("  · " + t);
    log("── 安装目录结构 ──");
    log(listing || "(候选目录都不存在)");
    fail("exe-not-found", "静默安装后没有找到 OwnChat.exe（NSIS 安装目录与预期不符）");
  }
  evidence.install.exe = found.exe;
  evidence.install.via = found.via;
  writeJson("install.json", evidence.install);
  log(`[install] OwnChat.exe: ${found.exe} (via ${found.via})`);

  // 有些 NSIS 模板在静默安装后仍会拉起一次 App；单实例插件会让我们的启动进程立刻退出。
  // 先收干净（不会影响刚装好的文件），再以远程调试参数启动唯一实例。
  killApp(null);
  await sleep(2000);

  // 3) 启动（WebView2 远程调试端口）
  // Tauri 的 WebView2 不读取 WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS；Rust 建窗时只认
  // OWNCHAT_SMOKE_REMOTE_DEBUG 这个显式开关，再由 additional_browser_args 传 9222。
  const env = {
    ...process.env,
    OWNCHAT_SMOKE_REMOTE_DEBUG: "1",
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--remote-debugging-port=9222",
  };
  const child = spawn(found.exe, [], { cwd: path.dirname(found.exe), env, detached: true, stdio: "ignore", windowsHide: true });
  child.unref();
  evidence.appPid = child.pid || null;
  log(`[launch] pid=${evidence.appPid} WebView2 远程调试端口 9222`);

  // 4) 等 sidecar（/__ui/status），有界重试 60×2s
  let status = null;
  let lastStatusError = "";
  for (let i = 1; i <= 60; i++) {
    if (!appAlive(evidence.appPid)) {
      const src = copyHostLog();
      fail("sidecar-not-running", `App 进程已退出（pid ${evidence.appPid}），sidecar 没起来${src ? `；host.log: ${src}` : ""}`);
    }
    try {
      const r = await fetchJson(evidence.statusUrl, 2500);
      if (r.json && typeof r.json === "object") {
        status = r.json;
        evidence.status = status;
        log(`[status] 第 ${i} 次探测成功（HTTP ${r.status}）`);
        break;
      }
    } catch (e) {
      lastStatusError = String(e.message || e);
      if (i % 5 === 0) log(`[status] 等待 sidecar… 第 ${i}/60 次（${lastStatusError}）`);
    }
    await sleep(2000);
  }
  if (!status) {
    const src = copyHostLog();
    fail(
      "sidecar-not-running",
      `等待 ${evidence.statusUrl} 超时（60×2s）；最后一次错误：${lastStatusError}${src ? `；host.log: ${src}` : "；没有 host.log"}`
    );
  }
  writeJson("status.json", status);
  log("── /__ui/status ──");
  log(JSON.stringify(status, null, 2));

  // 5) CDP：等页面 target
  let target = null;
  let targetsDump = null;
  for (let i = 1; i <= 45; i++) {
    try {
      const r = await fetchJson(evidence.cdpUrl, 2500);
      const list = Array.isArray(r.json) ? r.json : [];
      targetsDump = list;
      target = list.find((t) => t && t.type === "page" && t.webSocketDebuggerUrl) || null;
      if (target) break;
    } catch (e) {
      if (i % 5 === 0) log(`[cdp] 等待 9222… 第 ${i}/45 次（${String(e.message || e)}）`);
    }
    await sleep(1000);
  }
  if (!target) {
    writeJson("cdp-targets.json", targetsDump || []);
    fail("cdp-unreachable", "127.0.0.1:9222 上没有可用的 page target（WebView2 远程调试没开或页面未创建）");
  }
  log(`[cdp] target: ${target.type} ${target.url}`);

  let ws;
  let send;
  try {
    ws = await connectWebSocket(target.webSocketDebuggerUrl);
    send = cdpClient(ws);
    await send("Runtime.enable", {}, 10000);
    await send("Page.enable", {}, 10000);
  } catch (e) {
    fail("cdp-unreachable", `CDP 连接失败：${String(e.message || e)}`);
  }

  // 6) 等页面「稳定」：gate 跑过、splash 收起（或者已经跳到下载版），连续 4 秒成立。
  //    闸门的 update 最长 15s，这里给 120s 总预算。
  let page = null;
  let stable = 0;
  let lastProbeError = "";
  for (let i = 1; i <= 120; i++) {
    let p = null;
    try {
      const r = await send("Runtime.evaluate", { expression: PAGE_PROBE, returnByValue: true }, 8000);
      p = r && r.result ? r.result.value : null;
    } catch (e) {
      lastProbeError = String(e.message || e);
    }
    if (p && typeof p === "object") {
      page = p;
      evidence.page = p;
      const looksSettled =
        p.readyState === "complete" &&
        p.dom &&
        p.desktop &&
        p.hostApi &&
        !!p.contractKey &&
        p.tauriInvoke &&
        p.gateRan &&
        !p.splash &&
        (ON_DOWNLOADED(p.href) || ON_SEED(p.origin));
      stable = looksSettled ? stable + 1 : 0;
      if (i % 5 === 0 || stable > 0) {
        log(`[page] ${i}s href=${p.href} gate=${p.gateRan} splash=${p.splash} dom=${p.dom} desktop=${p.desktop} hostApi=${p.hostApi}`);
      }
      if (stable >= 4) break;
    }
    await sleep(1000);
  }

  // 下载版可能已替换页面：用最终状态判定 URL 该是哪一个。
  let finalStatus = null;
  try {
    finalStatus = (await fetchJson(evidence.statusUrl, 3000)).json;
  } catch (e) {
    lastProbeError = String(e.message || e);
  }
  evidence.statusAfterSettle = finalStatus;
  if (finalStatus) {
    writeJson("status-after-settle.json", finalStatus);
    log("── /__ui/status（页面稳定后）──");
    log(JSON.stringify(finalStatus, null, 2));
  }

  // 7) 截图先落盘：后面的断言无论哪条失败，evidence 里都必须有当时页面长什么样。
  try {
    const shot = await send("Page.captureScreenshot", { format: "png" }, 20000);
    if (shot && shot.data) {
      const png = path.join(OUT, "first-launch.png");
      fs.writeFileSync(png, Buffer.from(shot.data, "base64"));
      evidence.screenshot = { ok: true, file: "first-launch.png", bytes: fs.statSync(png).size };
      log(`[screenshot] ${png} (${evidence.screenshot.bytes} bytes)`);
    } else {
      evidence.screenshot = { ok: false, error: "Page.captureScreenshot 没有 data" };
    }
  } catch (e) {
    evidence.screenshot = { ok: false, error: String(e.message || e) };
    log(`! 截图失败：${evidence.screenshot.error}`);
  }

  // 8) 断言（每条失败都带独立 kind，CI 日志第一行就能分辨卡在哪一段）
  if (!page) {
    fail("page-not-loaded", `CDP 连续 120s 拿不到页面状态；最后一次错误：${lastProbeError || "(无)"}`);
  }
  if (!record("页面已加载（#app 或 #composer 存在）", page.dom, `href=${page.href}`)) {
    fail("page-not-loaded", `页面 DOM 没有预期节点：#app / #composer 都不存在（href=${page.href}）`);
  }
  if (!record("首启闸门已跑完（不卡 splash）", page.gateRan && !page.splash, `gateRan=${page.gateRan} splash=${page.splash}`)) {
    fail("gate-stuck", `首启闸门一直停在 splash（__ownchatSplash 未消失），status/update 链路卡死；lastError=${(finalStatus || status).lastError || "无"}`);
  }
  if (!record("window.__OWNCHAT_DESKTOP__ === true", page.desktop, `hostBase=${page.hostBase || "(空)"}`)) {
    fail("desktop-marker-missing", `初始化脚本没有设置 __OWNCHAT_DESKTOP__（hostBase=${page.hostBase || "(空)"}）`);
  }
  if (!record(
    `sidecar 报告 ready=true（source=${(finalStatus || status).source}）`,
    (finalStatus || status).ready === true,
    `version=${(finalStatus || status).version || "(空)"} lastError=${(finalStatus || status).lastError || "无"}`
  )) {
    fail("ui-not-ready", `sidecar 既没有下载版也没有可用 seed（source=${(finalStatus || status).source}，lastError=${(finalStatus || status).lastError || "无"}）`);
  }
  if (!record(
    "window.hostApi 存在且至少一个契约 key 可用",
    page.hostApi && !!page.contractKey,
    `contract=${page.contractKey || "无"}`
  )) {
    fail("host-api-missing", `window.hostApi 缺失或没有任何契约 key（hostApi=${page.hostApi} contract=${page.contractKey || "无"}）`);
  }
  if (!record("hostApi.service('tauriSvc') 可用（宿主命令桥）", page.tauriSvc && page.tauriInvoke, `available=${page.tauriAvailable} internals=${page.tauriInternals}`)) {
    fail("host-api-missing", `hostApi.service("tauriSvc") 或 invoke 缺失（available=${page.tauriAvailable} internals=${page.tauriInternals}）`);
  }

  // 真正的宿主命令 roundtrip：ping → "pong"
  let ping = { ok: false, error: "未执行" };
  try {
    const r = await send("Runtime.evaluate", { expression: PING_EXPR, returnByValue: true, awaitPromise: true }, 20000);
    ping = (r && r.result && r.result.value) || { ok: false, error: "无返回值" };
  } catch (e) {
    ping = { ok: false, error: String(e.message || e) };
  }
  evidence.ping = ping;
  if (!record("宿主命令 roundtrip：tauriSvc.invoke('ping') → pong", ping.ok === true, ping.ok ? String(ping.value) : String(ping.error))) {
    fail("host-call-failed", `Tauri 命令 ping 调用失败：${ping.error || ping.value || "未知原因"}`);
  }

  const st = finalStatus || status;
  const downloaded = st.downloaded === true;
  const urlOk = downloaded ? ON_DOWNLOADED(page.href) : ON_SEED(page.origin);
  record(
    downloaded ? "URL 指向下载版 http://127.0.0.1:8787/" : "URL 留在 seed 兜底页（tauri origin，首启正常）",
    urlOk,
    `downloaded=${downloaded} href=${page.href} origin=${page.origin}`
  );
  if (!urlOk) {
    fail(
      "wrong-page-url",
      downloaded
        ? `status 报告已有下载版（downloaded=true），但页面 URL 不是 http://127.0.0.1:8787/：${page.href}`
        : `status 没有下载版（source=${st.source}），页面却不在 tauri origin：${page.href}`
    );
  }

  // 9) 收尾：host.log + 证据 + 退出码
  copyHostLog();
  writeJson("cdp.json", { target: { id: target.id, type: target.type, url: target.url }, page, status: st, ping, checks: evidence.checks });

  const failedChecks = evidence.checks.filter((c) => !c.ok);
  if (failedChecks.length) {
    writeJson("evidence.json", evidence);
    fail("assertions-failed", `${failedChecks.length} 项断言失败：${failedChecks.map((c) => c.name).join(" / ")}`);
  }

  log("");
  log(`✓ smoke 通过：安装 → sidecar → 页面(${downloaded ? "下载版" : "seed 兜底"}) → 桌面标记 → hostApi → host 命令`);
  writeJson("evidence.json", evidence);
  try {
    ws.close();
  } catch (e) {}
  killApp(evidence.appPid);
  process.exit(0);
}

main().catch((e) => {
  fail("unexpected", String((e && e.stack) || e));
});
