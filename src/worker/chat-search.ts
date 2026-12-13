// src/worker/chat-search.ts — 普通聊天里的联网搜索工具循环。
//
// 开关打开时给上游挂一个 web_search 工具；模型要搜就由 worker 自己查（复用 runSearch：
// Exa 可选 + DDG/Bing 兜底），结果回灌后再让它作答。最多 2 轮防跑飞；只有"最后一轮"
// 走原有流式管线，前端打字机效果不变。
// 为什么在 worker 侧查：DeepSeek 官方 API 没有服务端搜索（官方文档里内置工具标 Ignored），
// 所以"联网"这件事只能由我们自己的 Worker 代查。
import { fetchWithTimeout } from "./http.ts";
import { runSearch, formatSearchForModel } from "./search.ts";
import { swallow } from "../swallow.ts";
import type { ChatMessage } from "./chat-messages.ts";
import type { Provider } from "../model/providers.ts";
import { shouldUseGateway, createWorkerGateway, maskUpstreamBody, workerInfo } from "../gateway/worker.ts";

export interface ChatSearchInput {
  env: Env;
  endpoint: string;
  apiKey: string;
  provider: Provider;
  model: string;
  thinking: string;
  cleanedMessages: ChatMessage[];
  tools: unknown[] | null;
  deepAllowed: boolean;
  thinkParams: Record<string, unknown>;
}

/** 返回是否真的搜过（搜过 → 调用方摘掉工具，强制模型出正文）。 */
export async function runChatSearchRounds(input: ChatSearchInput): Promise<boolean> {
  const { env, endpoint, apiKey, provider, model, thinking, cleanedMessages, tools, deepAllowed, thinkParams } = input;
  const SEARCH_TOOL = {
    type: "function",
    function: {
      name: "web_search",
      description: "联网搜索。需要实时或较新的信息（新闻、价格、版本号、赛事、人物近况、你知识外的事实）时调用；返回标题+摘要+链接。"
        + (deepAllowed ? "" : "注意：本部署未开启深搜，deep 字段请一律填 false。"),
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词（中英文均可）" },
          deep: { type: "boolean", description: "是否深搜：普通搜索不够准/不够全时才置 true（可能产生额外成本）" },
        },
        required: ["query", "deep"],
        additionalProperties: false,
      },
      strict: true,
    },
  };
  const stripStrict = (list) => list.map((t) => ({ type: t.type, function: { name: t.function.name, description: t.function.description, parameters: t.function.parameters } }));
  // The probe is non-stream by construction (its reply is read as a tool call). One bridge for the
  // whole loop, so a placeholder issued in round 1 is the one round 2 and the final answer restore.
  // Built-in providers only: the caller passes a BYO provider when the request is BYO, and a BYO
  // endpoint must never receive placeholders — `provider.keyEnv === null` is exactly that case.
  const envKey = env.GATEWAY_REDACT_KEY;
  const gateway = shouldUseGateway({ stream: false, byo: provider.keyEnv === null, envKey: envKey }) && envKey !== undefined
    ? createWorkerGateway(envKey)
    : null;
  let rounds = 0, searched = false;
  while (rounds < 2) {
    const sendTools = (tools || []).concat([SEARCH_TOOL]);
    const probeBody = { model: model, stream: false, messages: cleanedMessages, tools: sendTools, tool_choice: "auto", ...thinkParams };
    const probeHeaders = { ...(apiKey ? { Authorization: `Bearer ${apiKey}` } : {}), "Content-Type": "application/json" };
    // 首字节预算按渠道数据取 max（NIM 免费档冷启动 38s）
    const probeTimeout = Math.max(thinking === "enabled" ? 90000 : 60000, Number(provider.ttfbTimeoutMs) || 0);
    // Mask each probe body through the same bridge: the loop's messages grow between rounds, and a
    // body is masked where it is sent. A reject here is the hook's call and stops the loop; the
    // normal pipeline then answers with the whole request, which is what the caller sees.
    async function probeBodyJSON(b: unknown): Promise<string> {
      const json = JSON.stringify(b);
      if (!gateway) return json;
      const masked = await maskUpstreamBody(gateway, json, workerInfo("chat", model, "/api/chat"));
      return masked.rejected ? json : masked.body;
    }
    let probe = await fetchWithTimeout(endpoint, { method: "POST", headers: probeHeaders, body: await probeBodyJSON(probeBody) }, probeTimeout);
    if (!probe.ok && probe.status === 400) {
      // 上游不认 strict（部分 OpenAI 兼容端点）→ 去掉 strict 重试一次，工具本身仍然可用
      const t = await probe.text().catch(() => "");
      if (/strict/i.test(t)) {
        const relaxed = Object.assign({}, probeBody, { tools: stripStrict(sendTools) });
        probe = await fetchWithTimeout(endpoint, { method: "POST", headers: probeHeaders, body: await probeBodyJSON(relaxed) }, probeTimeout);
      } else {
        break; // 其它 400：不在这里吞，交回正常管线按原逻辑报错
      }
    }
    if (!probe.ok) break;
    // Restore before the tool call is read: the model's arguments must carry the real values, not the
    // placeholders, or the search would run on a masked query.
    let pj = await probe.json().catch(() => null);
    if (gateway && pj !== null) {
      try { pj = JSON.parse(gateway.onResponse(JSON.stringify(pj))); } catch { /* a body that is not JSON stays as it came */ }
    }
    const pmsg = pj && pj.choices && pj.choices[0] && pj.choices[0].message;
    const calls = (pmsg && pmsg.tool_calls) || [];
    const wantSearch = calls.some((c) => c && c.function && c.function.name === "web_search");
    if (!wantSearch) break; // 模型不需要搜索 → 直接进正常出稿
    // G1 契约 —— needsReasoningHistory 渠道的 assistant 历史必带 reasoning_content
    // （缺失/空也给 ""）。探针推入的这条此前没带，下一轮探针与最终管线都会吃 400。
    const probeAssistant: ChatMessage = { role: "assistant", content: (pmsg && pmsg.content) || "", tool_calls: calls };
    if (provider.needsReasoningHistory) {
      probeAssistant.reasoning_content = (pmsg && typeof pmsg.reasoning_content === "string") ? pmsg.reasoning_content : "";
    }
    cleanedMessages.push(probeAssistant);
    for (const c of calls) {
      let args: Record<string, unknown> = {};
      try { args = JSON.parse((c.function && c.function.arguments) || "{}"); } catch (_) { swallow("worker.chat-search", _); }
      let toolText = "";
      if (c.function && c.function.name === "web_search") {
        const q = String(args.query || "").trim();
        if (!q) toolText = "错误：缺少 query";
        else {
          const r = await runSearch(env, q, { n: 5, deep: deepAllowed && args.deep === true });
          toolText = formatSearchForModel(q, r);
          if (r && r.ok !== false) searched = true;
        }
      } else {
        toolText = "错误：本会话只提供 web_search 工具。";
      }
      cleanedMessages.push({ role: "tool", tool_call_id: c.id, content: toolText });
    }
    rounds++;
  }
  if (searched) {
    cleanedMessages.push({
      role: "system",
      content: "上面的 web_search 结果是你自己 Worker 的实时检索结果。请基于这些结果回答；引用具体信息时在句末附来源链接（如 <https://…>）。若结果与问题无关，就如实说没查到。",
    });
  }
  return searched;
}
