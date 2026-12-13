// src/worker/summarize.ts — POST /api/summarize：把早期对话压成一段剧情摘要。
import { resp, fetchWithTimeout } from "./http.ts";
import { checkAuth, chatMode, hasCustomProvider, privateOnlyResp, byoRequiredResp } from "./auth.ts";
import { resolveProvider, isAllowedModelIdFor } from "../model/providers.ts";
import { buildSummarizeSysPrompt } from "../prompts/layers/chat.ts";
import { shouldUseGateway, createWorkerGateway, maskUpstreamBody, workerInfo } from "../gateway/worker.ts";

// 上下文摘要 — 调 DeepSeek V4-Flash（最便宜）把早期对话压成一段剧情摘要
export async function handleSummarize(request: Request, env: Env): Promise<Response> {
  // 与 handleChat 同一套 CHAT_MODE 闸门
  const _auth = checkAuth(request, env);
  if (_auth === false) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  // 删除前置硬门 —— E1 渠道路由后 key 检查在 resolveProvider
  // 之后按渠道做(下方 summarizeKey),只配 NIM/自定义渠道的用户不再被 DEEPSEEK_API_KEY 一刀切 500。
  let payload;
  try { payload = await request.json(); } catch { return resp("Bad JSON", "text/plain; charset=utf-8", 400); }
  if (_auth !== true) {
    const _mode = chatMode(env);
    if (_mode === "private") return privateOnlyResp();
    if (_mode === "byo" && !hasCustomProvider(payload)) return byoRequiredResp();
  }
  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  if (!messages.length) return resp(JSON.stringify({ summary: "" }), "application/json; charset=utf-8");
  const priorSum = typeof payload?.priorSummary === "string" ? payload.priorSummary.trim() : "";
  const characterName = typeof payload?.characterName === "string" ? payload.characterName.trim() : "";
  const transcript = messages
    .filter(m => m && (m.role === "user" || m.role === "assistant") && typeof m.content === "string")
    .map(m => `${m.role === "user" ? "用户" : (m.speakerName || characterName || "角色")}：${m.content}`)
    .join("\n");
  const sysPrompt = buildSummarizeSysPrompt(priorSum);
  const userPrompt = `以下是要压缩的对话（${messages.length} 条）：\n\n${transcript}`;
  // 修复:原来直接引用 DEEPSEEK_ENDPOINT —— 它是 providers.js 的模块内 const,
  // 没 export,这里一执行就 ReferenceError(行号别写:会随改动漂移)。
  // 与 handleChat 同源的路由(BYO > providerId > mode 别名)——自定义渠道的
  // 用户也能用摘要;模型取本渠道闸内的 payload.model,否则渠道默认(deepseek 预设默认 deepseek-flash,
  // 即原 v4-flash 的"摘要用便宜档"口径)。
  const _sCfg = resolveProvider(Object.assign({ mode: "fast" }, payload || {})); // 无渠道信息的旧调用 → 仍默认 DeepSeek(对齐旧行为);带 mode/providerId 则跟随
  const summarizeProvider = _sCfg.provider;
  const summarizeKey = _sCfg.isCustom ? summarizeProvider.apiKey : (summarizeProvider.keyEnv ? env[summarizeProvider.keyEnv] : "");
  if (!summarizeKey) {
    return resp(`Missing ${summarizeProvider.keyEnv || "API key"} (please set it with wrangler secret).`, "text/plain; charset=utf-8", 500);
  }
  const _sModel = (payload?.model && isAllowedModelIdFor(summarizeProvider, _sCfg.isCustom, payload.model))
    ? String(payload.model).trim()
    : (summarizeProvider.defaultModel || "deepseek-flash");
  const rawBody = JSON.stringify((function () {
    const b: Record<string, unknown> = {
      model: _sModel, // 旧 deepseek-chat 已弃用;摘要默认走渠道最便宜档
      stream: false,
      messages: [
        { role: "system", content: sysPrompt },
        { role: "user", content: userPrompt },
      ],
    };
    // DeepSeek 方言的关思考参数只发给 DeepSeek 系渠道 ——
    // 旧版无条件携带,OpenAI 官方系端点对未知参数回 400
    if (summarizeProvider.thinkingStyle === "deepseek") b.thinking = { type: "disabled" };
    return b;
  })());

  // The summary path is non-stream. It can be BYO (`_sCfg.isCustom`, when the caller's payload
  // carries customProvider) and when it is, the endpoint belongs to the user and must not receive
  // placeholders — same red line as /api/chat. Otherwise it is masked whenever the operator turned
  // the gateway on: the user's early turns are exactly the text a summary is made from.
  const envKey = env.GATEWAY_REDACT_KEY;
  const gateway = shouldUseGateway({ stream: false, byo: _sCfg.isCustom, envKey: envKey }) && envKey !== undefined
    ? createWorkerGateway(envKey)
    : null;
  let body = rawBody;
  if (gateway) {
    const masked = await maskUpstreamBody(gateway, rawBody, workerInfo("chat", _sModel, "/api/summarize"));
    if (masked.rejected) {
      return resp(masked.message, "text/plain; charset=utf-8", masked.status);
    }
    body = masked.body;
  }

  const upstream = await fetchWithTimeout(
    summarizeProvider.endpoint,
    {
      method: "POST",
      headers: { "Authorization": `Bearer ${summarizeKey}`, "Content-Type": "application/json" },
      body: body,
    },
    30000
  );
  if (!upstream.ok) {
    // 不再回显上游错误原文 —— 上游报错有时会夹带请求内容,回显等于把
    // 用户对话片段写进响应。只回状态码,详情看 worker 日志。
    return resp(`Summarize upstream error ${upstream.status}`, "text/plain; charset=utf-8", 502);
  }
  const data = await upstream.json().catch(() => null);
  const summary = data?.choices?.[0]?.message?.content || "";
  const usage = data?.usage || null;
  let out = JSON.stringify({ summary: summary.trim(), usage });
  if (gateway) out = gateway.onResponse(out);
  return resp(out, "application/json; charset=utf-8");
}
