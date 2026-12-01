// src/worker/runtime.ts — GET /api/runtime：站点能力清单（profile / capabilities / limits）。
import { resp } from "./http.ts";
import { checkAuth, chatMode } from "./auth.ts";

// GET /api/runtime —— 站点能力清单（profile / capabilities / limits）。
// 口径与 /sync 一致：带 header 必须对（错的 401）；没带 header 是 guest，不阻塞聊天。
// profile 是「这台宿主属于哪一档」，由鉴权 + 可选环境变量 RUNTIME_PROFILE 决定：
//   · RUNTIME_PROFILE=guest|account|desktop|selfhost 时以它为准（自托管/桌面侧车用它盖章）；
//   · 否则带对的 Bearer → account，匿名 → guest。
// capabilities 是**能力表**（不是工具快照）：每一项对应客户端要启用的一个 provider 组
// （见 core/runtime-manifest.ts 的 RUNTIME_CAPABILITIES）。guest 至少保留 chat —— 没有账号的
// 页面也必须能说话；云端面（sync/data/presets/pc）只在鉴权通过且绑定存在时才开。
// limits 必须与服务端真实闸门同值：它由 test/runtime-manifest.test.mjs 与
// core/runtime-manifest.ts 的 DEFAULT_RUNTIME_LIMITS 双向对拍，并在 /sync 上做「限额+1 → 413」
// 的行为验证。改这里的数字必须同时改 worker 里的闸门与那张表。
const RUNTIME_PROFILE_NAMES = ["guest", "account", "desktop", "selfhost"];
const RUNTIME_LIMITS = {
  sync: { maxBodyBytes: 5 * 1024 * 1024 },
  syncCost: { maxBodyBytes: 512 * 1024 },
  syncExclude: { maxBodyBytes: 256 * 1024 },
  syncChat: { maxBodyBytes: 5 * 1024 * 1024 },
  syncChars: { maxBodyBytes: 5 * 1024 * 1024 },
  data: {
    maxBodyBytes: 12 * 1024 * 1024,
    maxSqlChars: 100000,
    maxTxStatements: 200,
    maxSearchLimit: 50,
    maxQueryChars: 200,
  },
  chatEvents: {
    maxBodyBytes: Math.floor(1.5 * 1024 * 1024),
    maxEventBytes: 256 * 1024,
    batch: 50,
    keep: 2000,
  },
};

function runtimeProfile(env: Env, authed: boolean): string {
  const override = String((env && env.RUNTIME_PROFILE) || "").trim().toLowerCase();
  if (RUNTIME_PROFILE_NAMES.indexOf(override) >= 0) return override;
  return authed ? "account" : "guest";
}

function runtimeCapabilities(env: Env, authed: boolean) {
  const configured = !!(env && String(env.CHAT_PASSWORD || "").trim());
  const mode = chatMode(env);
  // /api/fetch /api/search /api/tts 只在配了访问码时要求令牌；未配的部署匿名可用（与路由同口径）。
  const publicPaidApis = authed || !configured;
  return {
    chat: authed || mode !== "private",
    sync: authed && !!env.TAVERN_SYNC,
    data: authed && !!env.TAVERN_EVENTS,
    presets: authed,
    search: publicPaidApis,
    tts: publicPaidApis,
    image: true,
    pc: authed,
    deploy: authed,
  };
}

export function handleRuntimeManifest(request: Request, env: Env): Response {
  const auth = checkAuth(request, env);
  if (auth === false) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  const authed = auth === true;
  return resp(JSON.stringify({
    version: 1,
    profile: runtimeProfile(env, authed),
    capabilities: runtimeCapabilities(env, authed),
    limits: RUNTIME_LIMITS,
    source: "worker",
  }), "application/json; charset=utf-8", 200, { "Cache-Control": "no-store" });
}
