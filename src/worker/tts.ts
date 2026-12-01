// src/worker/tts.ts — POST /api/tts：DeepSeek 云端语音合成代理（key 只在 Worker env）。
import { resp, fetchWithTimeout } from "./http.ts";

// /api/tts — DeepSeek 云端语音合成代理。浏览器拿不到 DEEPSEEK_API_KEY,必须走 Worker。
// 官方 POST https://api.deepseek.com/v1/tools/tts (Bearer),text/voice_id/format/filter_markdown,
// 音频在响应体里流式返回。这里原样转发音频字节；上游的非 2xx 转成 JSON 错误,让前端能读原因。
// 与 /api/search 同口径:付费端点,配了 CHAT_PASSWORD 时要求有效令牌(前端 auth.js 自动注入)。
export async function handleTtsProxy(request: Request, env: Env): Promise<Response> {
  const key = ((env.DEEPSEEK_API_KEY || "").trim());
  if (!key) return resp(JSON.stringify({ error: "服务端未配置 DEEPSEEK_API_KEY" }), "application/json; charset=utf-8", 503);
  let body;
  try { body = await request.json(); } catch { return resp(JSON.stringify({ error: "请求体不是合法 JSON" }), "application/json; charset=utf-8", 400); }
  const text = typeof body?.text === "string" ? body.text.trim() : "";
  if (!text) return resp(JSON.stringify({ error: "text 不能为空" }), "application/json; charset=utf-8", 400);
  // 官方上限:10000 个计费字符(汉字算 2)、请求体 64 KiB。这里按 UTF-16 码元粗算并在入口截断,
  // 宁可少读一点也不让上游 400;voice_id/format 白名单,不把任意字段透传给第三方。
  const voiceId = body.voice_id === "tide" ? "tide" : "stella";
  const format = body.format === "pcm" ? "pcm" : "wav";
  const payload = {
    text: text.slice(0, 4000),
    voice_id: voiceId,
    format: format,
    filter_markdown: body.filter_markdown !== false,
  };
  let upstream;
  try {
    upstream = await fetchWithTimeout("https://api.deepseek.com/v1/tools/tts", {
      method: "POST",
      headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    }, 60000);
  } catch (e) {
    return resp(JSON.stringify({ error: "语音服务连接失败" }), "application/json; charset=utf-8", 504);
  }
  if (!upstream.ok) {
    const msg = (await upstream.text().catch(() => "")).slice(0, 200);
    const status = upstream.status === 429 || upstream.status === 503 ? upstream.status : 502;
    return resp(JSON.stringify({ error: "语音合成失败(" + upstream.status + ")", detail: msg }), "application/json; charset=utf-8", status);
  }
  const headers = {
    "Content-Type": format === "pcm" ? "audio/pcm" : "audio/wav",
    "Cache-Control": "no-store",
  };
  return new Response(upstream.body, { status: 200, headers });
}
