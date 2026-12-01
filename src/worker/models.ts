// src/worker/models.ts — 模型/渠道清单端点：/api/models、/api/providers、/api/custom-endpoint/models。
import { resp, fetchWithTimeout } from "./http.ts";
import { checkAuth } from "./auth.ts";
import { MODELS_FREE, MODELS_FAST } from "../model/data.ts";
import { PRESET_PROVIDERS, resolveProvider, isAllowedModelIdFor, fetchUpstreamModels } from "../model/providers.ts";

// GET /api/models?mode=free|fast —— 翻源站的模型列表给前端候选池抽屉。
// key 始终留在服务端(前端拿不到),返回前先用 isAllowedModelId 过一遭厂商白名单——
// NIM 上百来个模型,不过滤的话抽屉里糊一屏根本没法选。拉不到时回内置兜底表,UI 不至于空。
// 加 ?provider=<id|preset:id> 参数(压过 mode)—— 前端供应商管理按渠道拉取。
export async function handleModelsList(request: Request, env: Env): Promise<Response> {
  if (checkAuth(request, env) === false) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  const url = new URL(request.url);
  const mode = url.searchParams.get("mode") === "fast" ? "fast" : "free";
  // provider 参数优先(预设 id / preset:<id>),否则仍按 mode 别名解析 —— 向后兼容
  const _pcfg = resolveProvider({ mode, providerId: url.searchParams.get("provider") });
  const provider = _pcfg.provider;
  const builtin = provider.defaultModel
    ? [{ id: provider.defaultModel, label: provider.defaultModel }]
    : (mode === "fast" ? MODELS_FAST : MODELS_FREE).map((m) => ({ id: m.id, label: m.label }));
  const apiKey = provider.keyEnv ? env[provider.keyEnv] : "";
  const fail = (error: string) => resp(
    JSON.stringify({ ok: false, mode, provider: provider.id || provider.label, error, models: builtin, source: "builtin" }),
    "application/json; charset=utf-8", 200, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
  );
  if (!apiKey) return fail(`Missing ${provider.keyEnv}`);
  // 取数与过滤收在 src/model/providers.js(只做模型域的事,不碰 HTTP 组装)
  const res = await fetchUpstreamModels(provider, apiKey, {
    timeoutMs: 20000,
    filter: (id) => isAllowedModelIdFor(provider, false, id),
  });
  if (!res.ok) return fail(`Upstream ${res.error}`);
  const seen = new Set();
  const models = res.models
    .filter((m) => {
      const id = String((m && m.id) || "").trim();
      if (!id || seen.has(id)) return false;
      seen.add(id);
      return true;
    })
    .sort((a, b) => (String(a.id) < String(b.id) ? -1 : String(a.id) > String(b.id) ? 1 : 0))
    // recommended 透传给前端:首次拉取时只有这些默认勾上(data.js 的 NIM_RECOMMEND_PATTERNS)
    .map((m) => {
      const id = String(m.id).trim();
      return { id, label: id.includes("/") ? id.split("/").pop() : id, recommended: !!m.recommended };
    });
  if (!models.length) return fail("Upstream returned no usable model");
  return resp(
    JSON.stringify({ ok: true, mode, provider: provider.id || provider.label, source: provider.label, sourceTitle: provider.title || provider.label, count: models.length, models, builtin }),
    "application/json; charset=utf-8", 200, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
  );
}

// GET /api/providers —— 渠道注册表(预设)元数据,给前端「供应商管理」页用。
// 只暴露 UI 需要的字段;key 本体永不出服务端,configured 仅透出"服务端是否配过 key"的布尔。
export function handleProvidersList(request: Request, env: Env): Response {
  if (checkAuth(request, env) === false) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  const presets = Object.values(PRESET_PROVIDERS).map((p) => ({
    id: p.id,
    label: p.label, // ASCII 外部标识(请求 provider 参数用它)
    title: p.title || p.label, // 中文显示名
    endpoint: p.endpoint,
    keyEnv: p.keyEnv,
    configured: p.keyEnv ? !!env[p.keyEnv] : false,
    supportsThinking: !!p.supportsThinking,
    // 补 none / effort 直通 —— 原来只认 vllm/deepseek,会把新方言一律误报成 deepseek
    thinkingStyle: p.thinkingStyle === "vllm" ? "vllm"
      : (p.thinkingStyle === "none" ? "none" : (p.thinkingStyle === "effort" ? "effort" : "deepseek")),
    // effort 方言的可选档位（渠道自己声明；前端据此收窄下拉，避免发出上游不认的值）
    effortValues: Array.isArray(p.effortValues) && p.effortValues.length ? p.effortValues.slice(0, 8) : null,
    defaultModel: p.defaultModel || "",
  }));
  return resp(
    JSON.stringify({ ok: true, presets }),
    "application/json; charset=utf-8", 200, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
  );
}

// 自定义 OpenAI 兼容端点模型列表代理。
// 前端传 chat/completions 全路径或 base URL 均可；这里归一到 /v1/models。
// Key 不落 KV、不写日志、不返回前端，只用于本次代请求。失败时返回 ok:false，让前端保留手填 fallback。
export async function handleCustomEndpointModels(request: Request, env: Env): Promise<Response> {
  if (checkAuth(request, env) === false) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  let body;
  try { body = await request.json(); } catch { return resp("Bad JSON", "text/plain; charset=utf-8", 400, { "Access-Control-Allow-Origin": "*" }); }
  const endpoint = String((body && body.endpoint) || "").trim();
  const apiKey = String((body && body.apiKey) || "").trim();
  if (!endpoint) {
    return resp(JSON.stringify({ ok: false, error: "Missing endpoint", models: [] }), "application/json; charset=utf-8", 400, { "Access-Control-Allow-Origin": "*" });
  }
  let u;
  try { u = new URL(endpoint); } catch {
    return resp(JSON.stringify({ ok: false, error: "Bad endpoint", models: [] }), "application/json; charset=utf-8", 400, { "Access-Control-Allow-Origin": "*" });
  }
  if (u.protocol !== "https:" && u.protocol !== "http:") {
    return resp(JSON.stringify({ ok: false, error: "Only http/https endpoint is allowed", models: [] }), "application/json; charset=utf-8", 400, { "Access-Control-Allow-Origin": "*" });
  }
  if (/\/chat\/completions\/?$/.test(u.pathname)) u.pathname = u.pathname.replace(/\/chat\/completions\/?$/, "/models");
  else if (/^\/?$/.test(u.pathname)) u.pathname = "/v1/models"; // 允许只填 https://api.openai.com 这类裸域名
  else if (!/\/models\/?$/.test(u.pathname)) {
    u.pathname = u.pathname.replace(/\/$/, "") + "/models";
  }
  u.search = "";
  const upstream = await fetchWithTimeout(u.toString(), {
    method: "GET",
    headers: {
      ...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}),
      "Accept": "application/json",
    },
  }, 20000);
  if (!upstream.ok) {
    const txt = await upstream.text().catch(() => "");
    return resp(JSON.stringify({ ok: false, error: `Upstream ${upstream.status}`, detail: txt.slice(0, 300), models: [] }), "application/json; charset=utf-8", 200, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" });
  }
  const data = await upstream.json().catch(() => null);
  const raw = Array.isArray(data?.data) ? data.data : [];
  const seen = new Set();
  const models = raw
    .map((m) => String((m && m.id) || "").trim())
    .filter((id) => id && !seen.has(id) && seen.add(id))
    .sort()
    .map((id) => ({ id, label: id.includes("/") ? id.split("/").pop() : id }));
  return resp(
    JSON.stringify({ ok: true, source: u.origin, count: models.length, models }),
    "application/json; charset=utf-8", 200, { "Cache-Control": "no-store", "Access-Control-Allow-Origin": "*" }
  );
}
