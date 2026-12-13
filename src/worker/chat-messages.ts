// src/worker/chat-messages.ts — 上游消息形状与纯整形：
// 入站历史降级（其他角色 → user）、工具协议自愈、思考参数方言、鱼缸末条兜底。
import type { Provider } from "../model/providers.ts";

/**
 * 透传给上游的一条消息（OpenAI 兼容形状）。只声明真正读写到的字段：
 * 入站 payload 是客户端自定形状，出站这是唯一的收口 —— 字段名写错 tsc 会报。
 */
export interface ToolCall {
  id?: string;
  function?: { name?: string; arguments?: string };
}

export interface ChatMessage {
  role: string;
  content?: unknown;
  name?: string;
  tool_call_id?: string;
  tool_calls?: ToolCall[];
  reasoning_content?: string;
  speakerName?: string;
}

/**
 * 入站协议净化（权威边界）：旧版停止按钮会把"断掉的回合"原样落盘
 * （assistant.tool_calls 之后没有 tool 结果 / 孤儿 role:"tool"），重启后每次请求被上游 400；
 * G1 只删空 assistant，治不了这种协议断裂。客户端已有同语义自愈（app.js sanitizeToolProtocol
 * 复用 agent-kernel.pairPendingToolCalls），这里是第二道防线 —— 一次修好所有设备、所有历史会话
 * （脏数据在各自的 localStorage 里，不能指望每个客户端都跑新代码）。
 * 语义：① 全数组没有任何 assistant.tool_calls 声明过的 tool 消息 → 丢；
 *       ② 未配对的 tool_call → **紧邻**插入合成结果（协议要求 tool 结果紧跟对应调用，
 *          拖到数组末尾在历史中段是非法顺序）。
 */
export function normalizeToolProtocol(list: ChatMessage[]): ChatMessage[] {
  let touched = false;
  for (const m of list) {
    if (m && (m.role === "tool" || (m.role === "assistant" && Array.isArray(m.tool_calls) && m.tool_calls.length))) { touched = true; break; }
  }
  if (!touched) return list; // 纯 RP/聊天路径零开销

  const declared = new Set<string>();
  for (const m of list) {
    if (m && m.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const c of m.tool_calls) if (c && c.id) declared.add(c.id);
    }
  }
  const kept: ChatMessage[] = [];
  for (const m of list) {
    if (m && m.role === "tool" && (!m.tool_call_id || !declared.has(m.tool_call_id))) continue;
    kept.push(m);
  }
  const answered = new Set<string>();
  for (const m of kept) if (m && m.role === "tool" && m.tool_call_id) answered.add(m.tool_call_id);
  let repaired = 0;
  for (let i = kept.length - 1; i >= 0; i--) {
    const m = kept[i];
    if (!m || m.role !== "assistant" || !Array.isArray(m.tool_calls) || !m.tool_calls.length) continue;
    const missing = m.tool_calls.filter((c) => c && c.id && !answered.has(c.id));
    if (!missing.length) continue;
    const synth: ChatMessage[] = missing.map((c) => ({
      role: "tool",
      tool_call_id: c.id,
      content: JSON.stringify({ error: "回合被中断，工具结果未知（服务端协议自愈）" }),
    }));
    kept.splice(i + 1, 0, ...synth);
    for (const s of synth) answered.add(s.tool_call_id);
    repaired += synth.length;
  }
  if (repaired) {
    // 留痕（不静默：仓库纪律"缺东西要响"）—— 出现即说明有客户端送来了断裂协议
    console.log("[api/chat] 入站协议自愈：补写 " + repaired + " 条合成工具结果");
  }
  return kept;
}

/** G1（AstrBot 踩坑②）：过滤"既无 content 又无 tool_calls"的空 assistant 消息（DeepSeek 会 400）。 */
export function dropEmptyAssistantMessages(list: ChatMessage[]): ChatMessage[] {
  return list.filter((m) => {
    if (!m || m.role !== "assistant") return true;
    const hasContent = typeof m.content === "string" && m.content.trim();
    const hasCalls = Array.isArray(m.tool_calls) && m.tool_calls.length;
    return hasContent || hasCalls;
  });
}

/**
 * 多智能体串话修复：把「其他角色」的 assistant 消息转成 user 消息 + 【角色名】前缀，
 * 让模型清楚知道 history 里哪条不是自己说的。只把当前 speaker（characterCard.name）的
 * assistant 历史保持 assistant role；speakerName 缺失时 fallback 保持 assistant（旧历史兼容）。
 */
export function appendUpstreamHistory(
  target: ChatMessage[],
  messages: ChatMessage[],
  needsReasoningHistory: boolean,
  myName: string
): void {
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    // 内核 agent 循环：透传 tool 角色消息（工具执行结果），tool_call_id/name 一并带上
    if (msg.role === "tool") {
      const entry: ChatMessage = {
        role: "tool",
        content: typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content ?? ""),
      };
      if (msg.tool_call_id) entry.tool_call_id = msg.tool_call_id;
      if (msg.name) entry.name = msg.name;
      target.push(entry);
      continue;
    }
    if (msg.role !== "user" && msg.role !== "assistant") continue;
    const content = typeof msg.content === "string" ? msg.content
      : (Array.isArray(msg.content) ? msg.content : ""); // Vision: 数组 content（图文混合）原样透传
    if (msg.role === "assistant") {
      const speaker = typeof msg.speakerName === "string" ? msg.speakerName : "";
      // 内核 agent 循环：带 tool_calls 的 assistant 消息必须原样回传（否则下一轮 tool 结果无法配对）
      if (Array.isArray(msg.tool_calls) && msg.tool_calls.length) {
        const entry: ChatMessage = { role: "assistant", content: content || "", tool_calls: msg.tool_calls };
        // G1：推理模型要求 assistant 历史必带 reasoning_content，缺失/空也要给 ""（否则 400）
        if (needsReasoningHistory) {
          entry.reasoning_content = (typeof msg.reasoning_content === "string") ? msg.reasoning_content : "";
        }
        target.push(entry);
        continue;
      }
      if (myName && speaker && speaker !== myName) {
        // 其他角色 → 翻译成 user role，加发言者前缀
        target.push({ role: "user", content: `【${speaker}】${content}` });
        continue;
      }
      // 当前角色自己的历史 / 无 speakerName（单人模式）→ 保持 assistant
      const entry: ChatMessage = { role: "assistant", content };
      // G1：推理模型要求 assistant 历史必带 reasoning_content，缺失/空也要给 ""（否则 400）
      if (needsReasoningHistory) {
        entry.reasoning_content = (typeof msg.reasoning_content === "string") ? msg.reasoning_content : "";
      }
      target.push(entry);
    } else {
      target.push({ role: "user", content });
    }
  }
}

/**
 * 鱼缸讨论模式（relay/discuss）需确保 upstream messages 最后一条为 user role，
 * 否则 OpenAI 兼容 API 通常会报错（last must be user）。鱼缸引擎调空 user 文本触发，
 * 前端不向 session 注入引导消息，由 worker 端临时追加（不影响 session 历史）。
 */
export function ensureLastTurnIsUser(list: ChatMessage[], nudge: string): void {
  const reversed = [...list].reverse();
  const lastConv = reversed.find((m) => m.role === "user" || m.role === "assistant");
  if (!lastConv || lastConv.role === "assistant") {
    list.push({ role: "user", content: nudge });
  }
}

/**
 * 档位强弱序（弱→强），专门用来把"provider 不接受的档位"折叠到最近的可选项。
 * 比 services/gateway/ir-core.effortRank 多一个 minimal —— 上游确实会吐这个值
 * （OpenAI 官方 Responses 枚举有它），而 AMD/DeepSeek 系没有，必须能降下来。
 */
const EFFORT_RANK: readonly string[] = ["minimal", "low", "medium", "high", "xhigh", "max"];

/**
 * 把想要的档位换成该 provider 真正接受的最近档位。
 *
 * `allowed` 缺省或为空表示不限制，原样返回。同距离时取更强的一档：宁可多想一点，
 * 也不要因为一档之差把思考压没。
 *
 * 存在的理由（2026-12-06 实测促成）：上游对不认识的档位是**硬 400**，而 handleChat 的降级
 * 是"整轮去掉思考参数"——用户明明开着思考，静默变成不思考。先在本地换到最近合法值，
 * 绝大多数情况能把思考保住，也省掉一次 400 往返。
 */
function fitEffort(want: string, allowed: readonly string[] | undefined): string {
  if (allowed === undefined || allowed.length === 0) return want;
  if (allowed.includes(want)) return want;
  const rankOf = (e: string): number => {
    const i = EFFORT_RANK.indexOf(e);
    return i < 0 ? EFFORT_RANK.length : i;
  };
  const base = rankOf(want);
  let best = allowed[0];
  let bestGap = Number.POSITIVE_INFINITY;
  for (const a of allowed) {
    const r = rankOf(a);
    const gap = Math.abs(r - base);
    if (gap < bestGap || (gap === bestGap && r > rankOf(best))) {
      best = a;
      bestGap = gap;
    }
  }
  return best;
}

/**
 * 思考参数按 provider 方言装配 —— 免费档（NVIDIA NIM）也能开思考。
 *   · DeepSeek 官方：thinking:{type:"enabled"|"disabled"} + reasoning_effort
 *   · NIM / vLLM 系：chat_template_kwargs.thinking（官方对 deepseek-v3.1 等即以此控制模板 thinking 分支）
 */
export function buildThinkParams(provider: Provider, thinking: string, reasoningEffort: string | null): Record<string, unknown> {
  if (!provider.supportsThinking) return {};
  const enabled = thinking === "enabled";
  // 目标档位先折叠到 provider 声明的可接受集合（见 fitEffort 的注释）。
  const wanted = enabled && reasoningEffort ? fitEffort(reasoningEffort, provider.effortValues) : null;
  const effort = wanted ? { reasoning_effort: wanted } : {};
  // 第三种方言 effort —— 只发 reasoning_effort，绝不发 thinking。
  // 适用端点：AMD Token Factory（收到 thinking:{type} 直接 400）；以后同类的"只认 effort"端点可直接选它。
  // 关闭态发空对象：这类端点没有"强制不思考"的取值，不传即按模型默认（AMD 文档明载各模型默认不同）。
  if (provider.thinkingStyle === "effort") {
    return enabled ? { reasoning_effort: wanted || "medium" } : {};
  }
  if (provider.thinkingStyle === "vllm") {
    // 免费档只在「开启思考」时附加该参数 —— 关闭态保持与旧版一字不差的请求体，
    // 否则不认 chat_template_kwargs 的上游会给每次普通对话都多来一轮 400 降级重试。
    // 前端按模型档位表决定是否带 reasoning_effort —— 只有真有档位的模型才带，
    // 开/关型模型保持纯布尔，避免不认档位的模板 400。
    return enabled ? { chat_template_kwargs: { thinking: true, ...effort } } : {};
  }
  return { thinking: { type: thinking }, ...effort }; // DeepSeek 官方：关闭态也要显式下发 disabled
}
