/**
 * src/worker/chat-relay.ts — /api/chat 的协议中继支路。
 *
 * 客户端永远说 OpenAI Chat；上游说 Anthropic / Gemini 时，这条支路负责补齐差异：
 *   · 请求体：Chat body → services/gateway/relay.ts#buildUpstreamBody（parseChat → IR → 上游协议）
 *   · 鉴权头：Anthropic 用 x-api-key + anthropic-version；Gemini 用 x-goog-api-key；都不是 Bearer
 *   · 响应：上游 SSE → relayResponseStream（decoder → IR → ChatEncoder）→ 客户端看到的 Chat SSE
 *
 * 这里只做 HTTP 与协议选择，不解析任何协议 —— 编解码全在 services/gateway/ 的移植资产里。
 * 只在 provider.wire !== "chat" 时被 handleChat 调用；Chat 协议仍走原来的零成本 passthrough。
 * @module src/worker/chat-relay
 */

import { resp, fetchWithTimeout } from "./http.ts";
import type { Provider } from "../model/providers.ts";
import type { ChatMessage } from "./chat-messages.ts";
import {
  buildUpstreamBody, decodeSseToResult, relayResponseStream, type RelayWire,
} from "../../services/gateway/relay.ts";
import { renderChat } from "../../services/gateway/chat-body.ts";
import { decodeGemini } from "../../services/gateway/gemini-decode.ts";
import type { GatewayPorts } from "../../services/gateway/ir.ts";

/** handleChat 已解析好的全部输入；这里不再重读 payload。 */
export interface RelayChatArgs {
  provider: Provider;
  wire: RelayWire;
  model: string;
  apiKey: string;
  endpoint: string;
  mode: string;
  wantStream: boolean;
  thinking: string;
  reasoningEffort: string | null;
  temperature: number | null;
  topP: number | null;
  maxTokens: number | null;
  stop: string[] | null;
  responseFormat: Record<string, unknown> | null;
  messages: ChatMessage[];
  tools: unknown[] | null;
  toolChoice: unknown;
}

/** Anthropic 的 max_tokens 是必填；客户端没给时用这个默认值（足够一次完整回复 + 思考预算）。 */
const DEFAULT_MAX_TOKENS = 8192;

/** 一次中继请求的端口：只依赖 Date.now / crypto，不碰任何全局可写状态。 */
function relayPorts(): GatewayPorts {
  return {
    now: () => Date.now(),
    newID: () => crypto.randomUUID(),
    log: (message: string) => console.log("[chat-relay] " + message),
  };
}

/** 上游 host，仅 Anthropic 的缓存/effort 判定用；坏 URL 不该让请求挂掉。 */
function hostOf(endpoint: string): string {
  try {
    return new URL(endpoint).host;
  } catch {
    return "";
  }
}

/**
 * Anthropic Messages 的端点补全。
 *
 * 用户在设置页填 endpoint 时会有三种习惯，三种都得能用：
 *   · `https://api.anthropic.com`        → 官方文档口径（base 到域名），补成 `/v1/messages`
 *   · `https://api.anthropic.com/v1`     → OpenAI 口径（base 带版本），补成 `/v1/messages`
 *   · `https://proxy/v1/messages`        → 已经写全了，原样
 *
 * 不补的后果很具体：2026-12-07 本地实测，填 `…/v1` 时请求打到 `/v1`，
 * 上游回 `Upstream error 404`。Tokenrouter 官方文档也明确说过 anthropic 的 baseURL
 * 末尾不能带 `/v1`（客户端会自动拼 `/v1/messages`），说明这是长期的坑点。
 */
export function anthropicEndpoint(endpoint: string): string {
  const q = endpoint.indexOf("?");
  const path = q < 0 ? endpoint : endpoint.slice(0, q);
  const params = q < 0 ? "" : "?" + endpoint.slice(q + 1);
  const trimmed = path.replace(/\/+$/, "");
  if (/\/messages$/.test(trimmed)) return trimmed + params;
  // 代理可能把版本段写成 /v1beta、/anthropic 之类；只有明确以 /v1 结尾时才当成已带版本。
  if (/\/v1$/.test(trimmed)) return trimmed + "/messages" + params;
  return trimmed + "/v1/messages" + params;
}

/**
 * 按 wire 构造鉴权头。
 *   · Anthropic Messages：x-api-key，另带 anthropic-version（官方必填版本头），不是 Bearer；
 *   · Gemini：x-goog-api-key（官方头部写法），不是 Bearer；
 *   · 空 key 允许（本地兼容端点/代理），此时只发 Content-Type。
 */
function upstreamHeaders(wire: RelayWire, apiKey: string): Record<string, string> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (wire === "anthropic") {
    if (apiKey) headers["x-api-key"] = apiKey;
    headers["anthropic-version"] = "2023-06-01";
  } else if (apiKey) {
    headers["x-goog-api-key"] = apiKey;
  }
  return headers;
}

/**
 * Gemini 的流式/非流式是两个方法名（:streamGenerateContent / :generateContent），
 * 流式还要 alt=sse。用户的 endpoint 里写了哪个方法就改哪个；两条都没写（代理端点）
 * 就原样放行，由代理自己决定怎么读 body。
 */
export function geminiEndpoint(endpoint: string, stream: boolean): string {
  const q = endpoint.indexOf("?");
  const path = q < 0 ? endpoint : endpoint.slice(0, q);
  const params = (q < 0 ? "" : endpoint.slice(q + 1)).split("&").filter((p) => p !== "");
  let outPath = path;
  if (stream) {
    if (outPath.includes(":generateContent")) outPath = outPath.replace(":generateContent", ":streamGenerateContent");
  } else if (outPath.includes(":streamGenerateContent")) {
    outPath = outPath.replace(":streamGenerateContent", ":generateContent");
  }
  const isStream = outPath.includes(":streamGenerateContent");
  const hasAlt = params.some((p) => p.toLowerCase().startsWith("alt="));
  if (isStream && !hasAlt) params.push("alt=sse");
  const kept = isStream ? params : params.filter((p) => !p.toLowerCase().startsWith("alt=sse"));
  return kept.length === 0 ? outPath : outPath + "?" + kept.join("&");
}

/**
 * 中继请求体：一个「中性的 Chat body」，交给 parseChat 读成 IR。
 *
 * 关键取舍：**不复用 provider 方言的 thinkExtra**（thinking:{type} / chat_template_kwargs 那些），
 * 也不把它们原样转发。理由是那些字段是按各家的 Chat 方言造的，Anthropic/Gemini 不认；而
 * parseChat 本身会读 `thinking` 与 `reasoning_effort`，所以这里只写用户「想开思考、想要几档」
 * 这个意图，具体的 budget_tokens / thinkingLevel 让 anthropicBody / buildGemini 从 IR 自己算。
 * 这样不会出现「同一件事被两套方言各注入一次」的重复参数。
 */
function buildChatBody(args: RelayChatArgs, includeThinking: boolean, upstreamStream: boolean): string {
  const body: Record<string, unknown> = {
    model: args.model,
    stream: upstreamStream,
    messages: args.messages,
    ...(args.tools ? { tools: args.tools } : {}),
    ...(args.tools && args.toolChoice !== undefined ? { tool_choice: args.toolChoice } : {}),
    ...(args.responseFormat ? { response_format: args.responseFormat } : {}),
    ...(args.temperature !== null ? { temperature: args.temperature } : {}),
    ...(args.topP !== null ? { top_p: args.topP } : {}),
    // Anthropic 必填。即使客户端没发，也给一个能同时容纳正文与思考的默认值。
    max_tokens: args.maxTokens ?? DEFAULT_MAX_TOKENS,
    ...(args.stop ? { stop: args.stop } : {}),
  };
  if (includeThinking) {
    // 中性 Chat 词汇：parseChat 读 reasoning_effort（thinking.type 只作为同一意图的显式标记）。
    // 用户没选档位时给 medium —— 开关打开了却静默不思考，比多花一点预算更糟。
    body.thinking = { type: "enabled" };
    body.reasoning_effort = args.reasoningEffort || "medium";
  }
  return JSON.stringify(body);
}

/** X-Thinking 响应头：与 handleChat 的旧口径一致，另标出因 400 降级的那一次。 */
function thinkingHeader(thinking: string, downgraded: boolean): string {
  if (thinking !== "enabled") return "disabled";
  return downgraded ? "enabled-downgraded" : "enabled";
}

/** 中继支路的总入口。所有错误都在这里变成 HTTP 响应，不向 handleChat 抛。 */
export async function handleRelayChat(args: RelayChatArgs): Promise<Response> {
  const ports = relayPorts();
  const host = hostOf(args.endpoint);
  // Anthropic 的非流式也向上游要流式：同一个端点、同样的计价，复用已经验证的解码链，
  // 而不是为「整条 message JSON」再写一个读取器。
  const upstreamStream = args.wantStream || args.wire === "anthropic";
  const url = args.wire === "gemini"
    ? geminiEndpoint(args.endpoint, upstreamStream)
    : anthropicEndpoint(args.endpoint);

  let includeThinking = args.thinking === "enabled";
  let thinkingDowngraded = false;

  const buildOptions = (wantThinking: boolean): RequestInit => ({
    method: "POST",
    headers: upstreamHeaders(args.wire, args.apiKey),
    body: buildUpstreamBody(
      args.wire,
      buildChatBody(args, wantThinking, upstreamStream),
      args.model,
      host,
      ports,
    ),
  });

  const startTime = Date.now();
  const baseTimeout = args.thinking === "enabled" ? 90000 : (args.wantStream ? 20000 : 60000);
  const timeoutMs = Math.max(baseTimeout, Number(args.provider.ttfbTimeoutMs) || 0);

  let upstream: Response;
  try {
    upstream = await fetchWithTimeout(url, buildOptions(includeThinking), timeoutMs);
  } catch (e) {
    // buildUpstreamBody 抛错（模型/消息形状不该出现）也在这里收口，给用户一个可读原因。
    return resp("relay request failed: " + String(e), "text/plain; charset=utf-8", 500);
  }
  // 上游不认思考参数（典型 400）→ 去掉思考重试一次，开关最多退化成「未生效」而不是整轮挂掉。
  if (!upstream.ok && upstream.status === 400 && includeThinking) {
    includeThinking = false;
    thinkingDowngraded = true;
    upstream = await fetchWithTimeout(url, buildOptions(false), timeoutMs);
  }
  if (args.provider.retryOnBusy && (upstream.status === 429 || upstream.status === 503)) {
    await new Promise((r) => setTimeout(r, 800));
    upstream = await fetchWithTimeout(url, buildOptions(includeThinking), timeoutMs);
  }

  if (!upstream.ok) {
    // 与 handleChat 同一套分诊：模型已下线/不存在归成可操作错误，其余只回状态码。
    let bodyText = "";
    try { bodyText = await upstream.clone().text(); } catch { /* 只读不到原文，按状态码回 */ }
    if ((upstream.status === 404 || upstream.status === 400) && /model/i.test(bodyText)) {
      return resp(
        JSON.stringify({
          error: `模型「${args.model}」在当前渠道不存在或已下线（上游 ${upstream.status}）。请选择新模型。`,
          code: "model_not_found",
        }),
        "application/json; charset=utf-8",
        400,
      );
    }
    return resp(`Upstream error ${upstream.status}`, "text/plain; charset=utf-8", 502);
  }

  const ttfb = Date.now() - startTime;
  const baseHeaders: Record<string, string> = {
    "X-TTFB-Ms": String(ttfb),
    "X-Model": args.model,
    "X-Mode": args.mode,
    "X-Thinking": thinkingHeader(args.thinking, thinkingDowngraded),
    "X-Upstream": args.provider.label,
  };

  // ── 非流式：整段读完，解成 IR Result，再渲染成 Chat completion JSON ──────────
  if (!args.wantStream) {
    let outBody: string;
    if (args.wire === "anthropic") {
      const raw = await upstream.text();
      outBody = renderChat(decodeSseToResult(args.wire, raw, ports), args.model, ports);
    } else {
      const data: unknown = await upstream.json().catch(() => null);
      if (data === null) {
        return resp("Upstream returned invalid JSON", "text/plain; charset=utf-8", 502);
      }
      outBody = renderChat(decodeGemini(data, ports), args.model, ports);
    }
    return resp(outBody, "application/json; charset=utf-8", 200, baseHeaders);
  }

  // ── 流式：上游 SSE → Chat SSE，逐块转码 ────────────────────────────────────
  if (!upstream.body) {
    return resp("Upstream returned no body", "text/plain; charset=utf-8", 502);
  }
  return new Response(relayResponseStream(upstream.body, args.wire, args.model, ports), {
    status: 200,
    headers: {
      "Content-Type": "text/event-stream; charset=utf-8",
      "Cache-Control": "no-cache, no-transform",
      "Connection": "keep-alive",
      ...baseHeaders,
      "X-Stream-Mode": "relay",
    },
  });
}
