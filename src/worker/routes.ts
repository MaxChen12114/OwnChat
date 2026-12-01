// src/worker/routes.ts — 路由装配：URL + method → 处理器；未命中返回 null 交回入口。
import { resp } from "./http.ts";
import { checkAuth, handleUnlock } from "./auth.ts";
import { handlePresetLibrary } from "./library.ts";
import { handleSync, handleSyncCost, handleSyncExclude, handleSyncChat, handleSyncChars } from "./sync.ts";
import { handleChatEvents } from "./chat-events.ts";
import { handleDataPlane } from "./data-plane.ts";
import { handleRuntimeManifest } from "./runtime.ts";
import { clientConfigJs } from "./client-config.ts";
import { handleModelsList, handleProvidersList, handleCustomEndpointModels } from "./models.ts";
import { handleChat } from "./chat.ts";
import { handleSummarize } from "./summarize.ts";
import { handleFetchProxy } from "./fetch-proxy.ts";
import { handleSearchProxy } from "./search.ts";
import { handleTtsProxy } from "./tts.ts";
import { handlePcProxy } from "../pc-proxy.ts";

export async function dispatch(request: Request, env: Env, ctx: ExecutionContext): Promise<Response | null> {
  const url = new URL(request.url);

  // 工具页已移入 /tools/*(public/tools/)。这里对旧地址做 302 兜底,
  // 保住外部书签/历史记录;配合 wrangler.toml 把这些前缀加进 run_worker_first
  // (不进 worker 的请求永远不会经过这里)。/image 特殊:指向 studio(原页本就是壳)。
  const OLD_TOOL_PATHS = {
    "/write": "/tools/write/",
    "/coding": "/tools/coding/",
    "/flow": "/tools/flow/",
    "/studio": "/tools/studio/",
    "/audio": "/tools/audio/",
    "/image": "/tools/studio/",
  };
  {
    const p = url.pathname;
    const base = "/" + p.split("/")[1]; // 首段,如 /write
    const target = OLD_TOOL_PATHS[base];
    if (target && (p === base || p.startsWith(base + "/"))) {
      const suffix = p === base ? "/" : p.slice(base.length);
      return Response.redirect(new URL(target.slice(0, -1) + suffix + url.search, url), 302);
    }
  }

  if (request.method === "GET" && url.pathname === "/config.js") {
    return resp(clientConfigJs(), "text/javascript; charset=utf-8");
  }

  // 站点能力清单。与 /sync 同一鉴权口径：错令牌 401，无令牌 = guest。
  if (request.method === "GET" && url.pathname === "/api/runtime") {
    return handleRuntimeManifest(request, env);
  }

  if (request.method === "POST" && url.pathname === "/api/chat") {
    return handleChat(request, env);
  }

  // 模型候选池 —— 设置页点「拉取模型列表」走这里,key 不出服务端
  if (request.method === "GET" && url.pathname === "/api/models") {
    return handleModelsList(request, env);
  }

  // 渠道注册表元数据(供应商管理页用)
  if (request.method === "GET" && url.pathname === "/api/providers") {
    return handleProvidersList(request, env);
  }

  // 自定义直连模型列表代理 —— 端点/API Key 由用户显式填写,
  // Worker 只代请求该端点的 /v1/models，避免浏览器 CORS/GFW；不持久化 Key。
  if (request.method === "POST" && url.pathname === "/api/custom-endpoint/models") {
    return handleCustomEndpointModels(request, env);
  }

  // GET 只回「有没有配访问码」，供设置页给出"未配置"的明示，而不是让用户对着死框输密码。
  if ((request.method === "POST" || request.method === "GET") && url.pathname === "/api/unlock") {
    return handleUnlock(request, env);
  }

  // remote-desk：远程电脑（私密模式闸门 + PC 隧道代理）
  // checkAuth 只认 Authorization: Bearer <CHAT_PASSWORD>；没解锁的手机拿不到 token。
  if (url.pathname === "/api/pc" || url.pathname.startsWith("/api/pc/")) {
    if (checkAuth(request, env) !== true) {
      return resp("Unauthorized", "text/plain; charset=utf-8", 401);
    }
    return handlePcProxy(request, env);
  }

  // 指令模块库 + 技能库（解锁门禁）。它们原本是 public/presets/*.json ——
  // 静态资产，人人可 GET，且锁定访客也会被 seeding（含 NSFW 字样的条目文本就这样流出去过）。
  // 收口成 POST + isUnlocked：锁定态 403，不泄漏任何库文本（与 bases 同一条纪律）。
  if (request.method === "POST" && url.pathname === "/api/presets") {
    return handlePresetLibrary(request, env);
  }

  if (request.method === "POST" && url.pathname === "/api/summarize") {
    return handleSummarize(request, env);
  }

  // AgentReach 兜底代理 —— safeFetch 直连失败时走这里(GET ?url=,绕 CORS/GFW)
  // 配置了聊天密码时要求有效令牌 —— 这两个端点是对外的代理/付费搜索直通面
  // (deep=1 直烧 Exa/DeepSeek 配额),不能匿名。前端 auth.js 对所有 /api/* 自动注入令牌,无感;
  // 未配密码的私人部署照常匿名可用(checkAuth null 放行)。
  if (url.pathname === "/api/fetch" || url.pathname === "/api/search" || url.pathname === "/api/tts") {
    if (request.method !== "OPTIONS" && (env.CHAT_PASSWORD || "").trim() && checkAuth(request, env) !== true) {
      return resp("Unauthorized", "text/plain; charset=utf-8", 401);
    }
  }
  if (url.pathname === "/api/fetch") {
    return handleFetchProxy(request);
  }

  // 服务端搜索 —— web_search 走这里。主通道 Exa(配 EXA_API_KEY),降级 DDG html。无 GFW / CORS
  if (url.pathname === "/api/search") {
    return handleSearchProxy(request, env);
  }

  // 云端朗读(DeepSeek /v1/tools/tts)的服务端代理,key 只在 Worker env。
  if (url.pathname === "/api/tts") {
    if (request.method !== "POST") return resp("Method not allowed", "text/plain; charset=utf-8", 405);
    return handleTtsProxy(request, env);
  }

  if ((request.method === "GET" || request.method === "PUT" || request.method === "DELETE") && url.pathname === "/sync") {
    return handleSync(request, env);
  }

  // 4.20: 费用独立同步通道,per-day per-field max merge,跨设备并发 PUT 不丢数据
  if ((request.method === "GET" || request.method === "PUT" || request.method === "DELETE") && url.pathname === "/sync/cost") {
    return handleSyncCost(request, env);
  }

  // 4.21-F: 排除清单独立同步通道,服务端按条目 ts LWW 合并,跨设备生效
  if ((request.method === "GET" || request.method === "PUT" || request.method === "DELETE") && url.pathname === "/sync/exclude") {
    return handleSyncExclude(request, env);
  }

  // 4.76: 聊天会话独立同步通道,slot 级合并 + tombstone,跨设备不再整段覆盖聊天
  if ((request.method === "GET" || request.method === "PUT" || request.method === "DELETE") && url.pathname === "/sync/chat") {
    return handleSyncChat(request, env);
  }

  // 4.78: 角色卡独立同步通道,按卡 id LWW 合并 + tombstone,跨设备不再被 main blob 整段覆盖
  if ((request.method === "GET" || request.method === "PUT" || request.method === "DELETE") && url.pathname === "/sync/chars") {
    return handleSyncChars(request, env);
  }

  // 数据面三端点。实现与 Node sidecar 共用 src/data-api.js，
  // 鉴权与 /sync 同口径（必须带对的 Bearer）；D1 未绑定一律 503，客户端照常降级。
  if (url.pathname === "/api/data/exec" || url.pathname === "/api/data/tx" || url.pathname === "/api/data/search") {
    return handleDataPlane(request, env, url);
  }

  // 实时聊天事件通道（D1 自增 seq + 短轮询）。D1 未绑定/表缺失返回 503，客户端自动降级。
  if ((request.method === "GET" || request.method === "POST" || request.method === "DELETE") && url.pathname === "/sync/chat/events") {
    try { return await handleChatEvents(request, env, ctx); }
    catch (e) {
      return resp(JSON.stringify({ error: "实时同步数据库不可用", code: "d1_error", detail: String((e && e.message) || e) }), "application/json; charset=utf-8", 503);
    }
  }

  // 未命中任何 API/同步路由：交回入口走图像代理与静态资产兜底。
  return null;
}
