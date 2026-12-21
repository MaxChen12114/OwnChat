// src/worker/chat.ts — POST /api/chat：提示词装配、上游转发、非流式/流式响应。
import { resp, fetchWithTimeout } from "./http.ts";
import { checkAuth, chatMode, hasCustomProvider, privateOnlyResp, byoRequiredResp, isUnlocked } from "./auth.ts";
import { resolveProvider, resolveRequestedModel } from "../model/providers.ts";
import { assembleSystemPrompt } from "../prompts/layers/assemble.ts";
import { resolveBaseId, resolveNeutralId, baseTextForId, neutralTextForId } from "../prompts/registry.ts";
import { buildCharacterBasePrompt, buildLayer2, isValidCard } from "../prompts/layers/rp.ts";
import { buildLorebookInstruction, buildReplyStyleInstruction, buildTurnNudge } from "../prompts/layers/chat.ts";
import {
  normalizeToolProtocol,
  dropEmptyAssistantMessages,
  appendUpstreamHistory,
  ensureLastTurnIsUser,
  buildThinkParams,
} from "./chat-messages.ts";
import type { ChatMessage } from "./chat-messages.ts";
import { runChatSearchRounds } from "./chat-search.ts";
import { deepSearchAvailable } from "./search.ts";
import { streamWithHeartbeat } from "./streaming.ts";
import { shouldUseGateway, createWorkerGateway, maskUpstreamBody, workerInfo } from "../gateway/worker.ts";
import type { MaskedBody } from "../gateway/worker.ts";
import { handleRelayChat } from "./chat-relay.ts";
import { swallow } from "../swallow.ts";

export async function handleChat(request: Request, env: Env): Promise<Response> {
  // 带 header 必须对；没带时按 CHAT_MODE 决定（open/byo/private）
  const _auth = checkAuth(request, env);
  if (_auth === false) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  let payload;
  try {
    payload = await request.json();
  } catch {
    return resp("Bad JSON", "text/plain; charset=utf-8", 400);
  }
  if (_auth !== true) {
    const _mode = chatMode(env);
    if (_mode === "private") return privateOnlyResp();
    if (_mode === "byo" && !hasCustomProvider(payload)) return byoRequiredResp();
  }

  // mode: "free"=免费档 | "fast"=快速档（渠道经 provider 注册表解析；预设默认 NVIDIA 免费档 / DeepSeek 官方，可在「设置→模型 API」改）
  const mode = payload?.mode === "fast" ? "fast" : "free";

  // 私密解锁闸门。未解锁 → 后端绝不下发解限底座(尺度层/身份铁则层/强制顺从层已删除),
  // 即使前端被改或直接打接口也套不出底座内容。锁态改注入另一套「基础行为准则」(neutrals/),
  // 两套注册表在 src/prompts/registry.js 里严格隔离 —— 锁定分支根本不读 BASES。
  const unlocked = isUnlocked(request, env, payload);

  // 自定义模型直连 —— payload.customProvider={endpoint,model,apiKey[,...]} 时,
  // 跳过预设白名单替换,直连用户自带的 OpenAI 兼容端点(GPT/Qwen/Kimi/本地 vLLM 等)。
  // 仍完整流经下方 staticParts 解限装配: 底座选择与模型无关(payload.baseId > 默认档),
  // 故自定义模型在解锁态(useBuiltinPersona)下同样吃解限底座。红线无关: 底座文本一字不改。
  // 统一渠道解析(BYO > payload.providerId 预设 > mode 别名)。旧 payload(仅 mode)行为不变。
  const _cfg = resolveProvider(payload);
  const byo = _cfg.isCustom ? _cfg.provider : null; // 下游多处按 byo 判分支,保留这个变量名
  // 类型化时发现：原 `const provider = _cfg.provider` 声明在 deepseekKit 分支之后，
  // 而该分支（payload.deepseekKit 是对象时）已经先读了 provider.id —— 真实运行时是 TDZ ReferenceError。
  // 声明前移即修复；预设渠道没有其它路径受影响（BYO 无 id，条件恒假）。
  const provider = _cfg.provider;

  // 4.69 G1: 是否给 assistant 历史补 reasoning_content,由 provider 能力位决定(不再写死 mode==="fast",将来新增思考型 provider 自动生效)
  const needsReasoningHistory = _cfg.provider.needsReasoningHistory;

  // 模型解析收敛到 src/model/providers.js。原来非法 id 会**静默回落内置占位符**
  // (`__free_placeholder__`)并发到上游 → 用户看到的是上游的费解报错;现在返回可操作的提示。
  // 空/占位符按渠道 defaultModel 兜底(新装开箱即用),不对口的 id 仍报错。
  const _resolved = resolveRequestedModel(_cfg, payload?.model);
  if (_resolved.error) {
    // 用 JSON 返回:前端能把这条提示原样显示给用户,比上游那句 "Authorization failed" 之类好懂得多
    return resp(JSON.stringify({ error: _resolved.error }), "application/json; charset=utf-8", 400);
  }
  const model = _resolved.model;

  // 「解限/自定义」总开关。锁态**不再**被钳成 false —— 锁态改为注入 neutrals/ 那套准则(见下方两支分流)。
  const useBuiltinPersona = payload?.use_builtin_persona !== false;
  const customSystemPrompt =
    typeof payload?.custom_system_prompt === "string"
      ? payload.custom_system_prompt.trim()
      : "";
  // 角色卡结构化数据 + 关系/情绪/思考模式开关（Phase 2）
  const characterCard = payload?.characterCard;
  const relation = typeof payload?.relation === "string" ? payload.relation : "default";
  const emotion = typeof payload?.emotion === "string" ? payload.emotion : "neutral";
  const thinking = payload?.thinking === "enabled" ? "enabled" : "disabled";
  // 4.69 G1: DeepSeek 思考强度 + OpenAI 兼容采样/JSON 模式透传(仅 payload 显式提供时带,默认保持旧行为)
  // 档位表放宽到 model-think 的全集 —— 原来只放行 high/medium/low,
  //   xhigh/minimal/max 会被静默丢弃(AMD 实测只认 xhigh/medium/low,high 直接报错)。
  //   上游不认的取值由 handleChat 的 400 降级重试兜底(去掉思考参数重试一次)。
  const reasoningEffort = ["minimal", "low", "medium", "high", "xhigh", "max"].includes(payload?.reasoning_effort) ? payload.reasoning_effort : null;
  const responseFormat = (payload?.response_format && typeof payload.response_format === "object") ? payload.response_format : null;
  const temperature = (typeof payload?.temperature === "number") ? payload.temperature : null;
  const topP = (typeof payload?.top_p === "number") ? payload.top_p : null;
  const maxTokens = (typeof payload?.max_tokens === "number" && payload.max_tokens > 0) ? Math.floor(payload.max_tokens) : null;
  const stop = (Array.isArray(payload?.stop) && payload.stop.length) ? payload.stop.slice(0, 16) : null;
  // 好感度数值（0-100，可选；未传或非法则不注入阶梯指令）
  const affection = typeof payload?.affection === "number" && !isNaN(payload.affection)
    ? Math.max(0, Math.min(100, payload.affection)) : null;
  // 多人对话场景：其他在场角色的名字（不含当前发言者）
  const sceneOtherNames = Array.isArray(payload?.sceneOtherNames) ? payload.sceneOtherNames : [];
  // 4.52 在场感 part2：可召唤的场景外角色名单（前端仅在群聊驱动场景下传入）
  const summonableNames = Array.isArray(payload?.summonableNames) ? payload.summonableNames : [];
  // 一次性阈值事件；先前剧情摘要
  const thresholdEvents = Array.isArray(payload?.thresholdEvents) ? payload.thresholdEvents : [];
  const priorSummary = typeof payload?.priorSummary === "string" ? payload.priorSummary : "";
  // 鱼缸讨论模式（fishbowl-engine 调用时传入）
  // fishbowlMode: "" | "relay" | "discuss"（空串走 orchestrate / V1 兼容路径）
  const fishbowlMode = typeof payload?.fishbowlMode === "string" ? payload.fishbowlMode : "";
  const topic = typeof payload?.topic === "string" ? payload.topic : "";
  // 提示词预设库（前端已 join('\n\n') 成一整段，worker 只负责追加在系统提示末尾）
  // 红线：解限底座(src/prompts/bases/ 下的 .md/.txt 与子目录)一字不改，本字段只能追加，不能替换
  let extraSystemPrompts = typeof payload?.extraSystemPrompts === "string" ? payload.extraSystemPrompts.trim() : "";
  // 4.21 占位符宏替换: 预设(starter-presets.json / 自定义)中的 char / user 替换为实际名字
  // 红线无关: 只作用于 extraSystemPrompts 追加层, 不触碰解限底座
  if (extraSystemPrompts) {
    const _charName = (characterCard && typeof characterCard.name === "string" && characterCard.name.trim()) ? characterCard.name.trim() : "角色";
    const _userName = (typeof payload?.userName === "string" && payload.userName.trim()) ? payload.userName.trim() : "用户";
    extraSystemPrompts = extraSystemPrompts
      .replace(/\{\{\s*char\s*\}\}/gi, _charName)
      .replace(/\{\{\s*user\s*\}\}/gi, _userName);
  }
  // 尺度层(L3)已删除 —— 提示词里不再有「尺度」这个概念;锁态与解锁态的差别只剩「注入哪一套注册表」。
  // payload.nsfwLevel / strictRoleplay 一律忽略(老客户端仍在发,不报错)。
  // 回复风格 (default / wechat / verbose) - 所有象限通用追加层
  const replyStyle = (payload?.replyStyle === "wechat" || payload?.replyStyle === "verbose") ? payload.replyStyle : "default";
  // 锁态不再「一律关掉内置提示词」(旧代码: `if (!unlocked) useBuiltinPersona = false;`),
  //   而是**换成另一套注册表**: 锁定 → neutrals/(基础行为准则), 解锁 → bases/(解限底座)。
  //   门禁没放宽,只是换了形状 —— 两支的注册表在 registry.js 里严格隔离,锁定分支根本不读 BASES,
  //   所以「锁定态传 baseId」既拿不到底座文本(有回归用例),也不会报错。
  // promptProfile="rp" 吃 Layer2 状态层(关系/情绪/好感/场景/摘要);"assist" 不吃。
  // dev / 尺度 两层删除后,这是 rp 与 assist **唯一**的差别。
  // 缺省回退: 有角色卡 → rp, 无卡 → assist(旧客户端不发该字段也不炸)。
  const promptProfile = (payload?.promptProfile === "rp" || payload?.promptProfile === "assist")
    ? payload.promptProfile
    : (isValidCard(characterCard) ? "rp" : "assist");
  const isRpProfile = promptProfile === "rp";
  // 状态层开关(设置里可见)。这也回答了「为什么默认就是 RP」——判定只有一条
  //   「有角色卡就注入状态层」,这个开关就是那个手动把手;关掉 → 角色卡照旧,只是不再注入
  //   【当前状态】那一段。缺省(字段不存在)= 开,老客户端行为不变。
  const injectStateLayer = payload?.stateLayer !== false;

  // Worker 端拼装 system prompt: 缓存友好分段——静态基座钉前缀,动态状态(Layer2)留到末尾。
  // 角色基座 = 角色卡本身(Layer1);身份铁则层已删除。
  const characterBasePrompt = buildCharacterBasePrompt(characterCard);
  const characterStatePrompt = (isRpProfile && injectStateLayer && isValidCard(characterCard))
    ? buildLayer2(relation, emotion, affection, sceneOtherNames, thresholdEvents, priorSummary, fishbowlMode, topic, characterCard.name || "", replyStyle, summonableNames)
    : "";

  // 内核 agent 循环: 透传工具调用协议
  //   tools/tool_choice 原样转上游(OpenAI 兼容 function calling)
  //   wantStream=false(payload.stream===false) → 非流式,返回完整 JSON(含 tool_calls)供前端 runAgentLoop 解析
  //   默认 stream=true,保持现有单轮流式聊天零改动
  const tools = Array.isArray(payload?.tools) && payload.tools.length ? payload.tools : null;
  // 联网搜索：最后一轮要能"摘掉工具"强制作答，所以走一个可变副本（见下方工具循环）。
  let finalTools = tools;
  // DeepSeek 全家桶服务端内置工具。只在 DeepSeek 预设渠道生效，且与客户端 webSearch
  // 探针互不干扰：探针用 sendTools 自己的副本，内置工具只在最终出稿这轮挂上。服务端完成工具调用
  // 与上下文拼接，SSE 里多出的 server_tool_use 块前端解析层不消费，正文照常出。
  const kit = payload?.deepseekKit && typeof payload.deepseekKit === "object" ? payload.deepseekKit : null;
  if (kit && provider.id === "deepseek") {
    const kitTools = [];
    if (kit.readUrl === true) kitTools.push({ type: "deepseek_read_url" });
    if (kit.safetyCheck === true) kitTools.push({ type: "safety_check" });
    if (kitTools.length) finalTools = (finalTools || []).concat(kitTools);
  }
  const toolChoice = payload?.tool_choice !== undefined ? payload.tool_choice : undefined;
  const wantStream = payload?.stream !== false;

  const messages = Array.isArray(payload?.messages) ? payload.messages : [];
  const upstreamMessages: ChatMessage[] = [];

  // ── 缓存友好的 system 装配 ───────────────────────────────
  // DeepSeek cache_hit 命中条件: 请求前缀逐字稳定。旧装配把动态状态(Layer2: 好感/情绪/摘要/
  // 场景)夹在 system 中段,每轮状态一变就击穿整个前缀,连带后面对话历史一起无法命中。
  // 新装配: 会话内稳定的内容(解限 base + 角色基座 + 回复风格 + 预设库)钉在前缀,半动态/动态内容
  // (世界书 + Layer2 状态)统一挪到 system 末尾——既最大化缓存命中,又借 recency 提升状态遵从。
  // 红线无关: 解限底座一字不改,仅调整各层在 system 内的先后顺序。
  // dev 回显闸门: 仅"已解锁(掌握访问码)的本人" + 前端 dev 面板显式带 _debugEcho 时,
  // 才把真实装配快照回传。锁定态/普通调用一律不回显,避免裸接口 dump 服务端解限 prompt。红线无关: 只读。
  const debugEcho = unlocked && payload?._debugEcho === true;
  const lorebookEntries = Array.isArray(payload?.lorebook) ? payload.lorebook : [];
  const lorebookInstr = buildLorebookInstruction(lorebookEntries);
  const replyStyleInstr = buildReplyStyleInstruction(replyStyle);

  // 静态前缀段(会话内逐字稳定 → 命中缓存);层顺序/拼接见 src/prompts/layers/assemble.js
  // 两套注册表按解锁态分流 —— 解锁读 bases/(payload.baseId),锁定读 neutrals/(payload.neutralId),
  // 各自走白名单(resolve*Id:乱传/缺省回落各自注册表的默认档)。锁定分支**不读 BASES**,
  // 所以「锁定态传 baseId」既拿不到底座文本、也不会报错(隔离回归见 redteam/e2e-prompts.mjs)。
  // 「解限/自定义」总开关(use_builtin_persona)对两边都生效：关掉 = 不注入任何内置提示词。
  const promptId = unlocked ? resolveBaseId(payload?.baseId) : resolveNeutralId(payload?.neutralId);
  const promptText = useBuiltinPersona ? (unlocked ? baseTextForId(promptId) : neutralTextForId(promptId)) : "";
  const { systemContent, staticParts, dynamicParts } = assembleSystemPrompt({
    baseText: promptText, characterBasePrompt, customSystemPrompt,
    replyStyleInstr, extraSystemPrompts, lorebookInstr, characterStatePrompt,
  });
  if (systemContent) {
    upstreamMessages.push({ role: "system", content: systemContent });
  }

  // 多智能体串话修复：其他角色的 assistant 历史降级为 user + 【角色名】前缀，
  // 当前 speaker 的 assistant 历史保持原样；speakerName 缺失时按单人模式兼容。
  const myName = (characterCard && typeof characterCard.name === "string") ? characterCard.name : "";
  appendUpstreamHistory(upstreamMessages, messages, needsReasoningHistory, myName);

  // 鱼缸模式（relay/discuss）需确保 upstream messages 最后一条为 user role，
  // 否则 OpenAI 兼容 API 通常会报错（last must be user）。
  if (fishbowlMode === "relay" || fishbowlMode === "discuss") {
    ensureLastTurnIsUser(upstreamMessages, buildTurnNudge(fishbowlMode, topic));
  }

  // G1（AstrBot 踩坑②）：过滤"既无 content 又无 tool_calls"的空 assistant 消息（DeepSeek 会 400）
  const cleanedMessages = dropEmptyAssistantMessages(normalizeToolProtocol(upstreamMessages));

  // 选择 provider(渠道注册表;BYO 直连时 provider 即用户自带配置;预设/providerId 解析见上方 _cfg)
  const apiKey = byo ? byo.apiKey : (provider.keyEnv ? env[provider.keyEnv] : "");
  // BYO 允许空 key(本地 vLLM/ollama 无需鉴权);内置 provider 仍要求配置 secret
  if (!byo && !apiKey) {
    return resp(
      `Missing ${provider.keyEnv} (please set it with wrangler secret).`,
      "text/plain; charset=utf-8",
      500
    );
  }
  const endpoint = provider.endpoint;

  // ── 非 Chat 协议（anthropic / gemini）走协议中继 ────────────────────────────
  // 只有 BYO 渠道能声明 wire（normalizeByoProvider 透传，缺省/非法值都是 "chat"），
  // 所以这段对预设渠道与旧请求完全不可见。转码逻辑全在 src/worker/chat-relay.ts +
  // services/gateway/relay.ts，这里只做分流。
  // 位置说明：不放在函数开头，是因为中继需要上面装配好的 system/messages 与校验过的 apiKey；
  // 提到 payload 刚解析的位置就得把整套提示词装配复制一份（那才是真正的维护深渊）。
  // 对下方 bodyFor / buildUpstreamOptions（GATEWAY_REDACT_KEY 在途改动）零侵入。
  const wire = provider.wire || "chat";
  if (wire !== "chat") {
    return handleRelayChat({
      provider, wire, model, apiKey: apiKey || "", endpoint, mode,
      wantStream, thinking, reasoningEffort, temperature, topP, maxTokens, stop,
      responseFormat, messages: cleanedMessages, tools: finalTools, toolChoice,
    });
  }

  // dev 回显快照(只反射不改): 把"真正发给模型"的 system 装配 + 最终 messages 原样打包,
  // 供本人 dev 面板做底层输入核对。仅 debugEcho 命中时构造,普通请求为 null 零开销。
  const _dbg = debugEcho ? {
    v: 1, t: "dbg", at: Date.now(),
    model, mode, upstream: provider.label, unlocked,
    thinking: provider.supportsThinking ? thinking : "n/a",
    reasoningEffort, temperature, topP, maxTokens, wantStream,
    flags: { useBuiltinPersona, prompt: (unlocked ? "base:" : "neutral:") + promptId, replyStyle, needsReasoningHistory, promptProfile, stateLayer: injectStateLayer },
    sysParts: staticParts.length + " static / " + dynamicParts.length + " dynamic",
    sysChars: systemContent.length,
    msgCount: cleanedMessages.length,
    systemContent,
    messages: cleanedMessages,
  } : null;

  const startTime = Date.now();

  // 思考参数按 provider 方言装配 —— 免费档（NVIDIA NIM）也能开思考。
  const thinkParams = buildThinkParams(provider, thinking, reasoningEffort);
  let activeThinkParams: Record<string, unknown> = thinkParams;
  let thinkingDowngraded = false; // 因上游 400 去掉思考参数时置位（用 X-Thinking 暴露，便于排查"开了思考没生效"）
  // 联网搜索（普通聊天）：worker 侧代查，最多 2 轮；最后一轮摘掉工具强制作答。
  if (payload?.webSearch === true && !byo) {
    // 深搜（按次计费）双门控：前端「深度搜索」开关打开 且 Worker 配了任一深搜后端的 key
    // （DeepSeek 搜索优先、Exa 次之）才允许；否则模型就算把 deep 写成 true 也只走免费 DDG
    // （不让一次"多花点钱"的调用溜过去）。旧实现只认 EXA_API_KEY，导致只配 DeepSeek key 的
    // 部署里「深度搜索」开关等于无效 —— 后端清单现在与 runSearch 共用 deepSearchAvailable()。
    const deepAllowed = payload?.webSearchDeep === true && deepSearchAvailable(env);
    const searched = await runChatSearchRounds({
      env, endpoint, apiKey, provider, model, thinking,
      cleanedMessages, tools, deepAllowed, thinkParams: activeThinkParams,
    });
    // 最后一轮摘掉工具：强制它出正文而不是再来一轮搜索（也挡住无限循环）
    if (searched) finalTools = null;
  }

  // Non-stream only, built-in providers only, and only when the operator set the key. BYO endpoints
  // are the user's own servers and streaming has no restore path yet — see src/gateway/worker.ts.
  const envKey = env.GATEWAY_REDACT_KEY;
  const gateway = shouldUseGateway({ stream: wantStream, byo: !!byo, envKey: envKey }) && envKey !== undefined
    ? createWorkerGateway(envKey)
    : null;
  // A hook that refuses the request answers with its own status, exactly once. It is recorded here
  // rather than thrown: the retry paths below are written against plain values, and a throw would
  // make them able to swallow the refusal.
  let gateReject: MaskedBody | null = null;
  // One masked body per (think parameters) spelling. The three fetch calls below share it: the first
  // try, the 400 think-parameter retry and the busy retry differ only in `thinkExtra`, so a masked
  // body is produced once per distinct spelling and a placeholder issued once is restored from that
  // same table. Without the gateway this map is never written and the body is built as before.
  const maskedBodies = new Map<string, string>();
  async function bodyFor(thinkExtra): Promise<string> {
    const json = JSON.stringify({
      model,
      stream: wantStream,
      ...(wantStream ? { stream_options: { include_usage: true } } : {}),
      messages: cleanedMessages,
      // 内核 agent 循环: 透传 function calling 协议(tools/tool_choice)
      ...(finalTools ? { tools: finalTools } : {}),
      ...(finalTools && toolChoice !== undefined ? { tool_choice: toolChoice } : {}),
      // 4.69 G1 / 4.82: 思考模式 + 强度(按 provider 方言;见上 thinkParams)
      ...thinkExtra,
      // 4.69 G1: OpenAI 兼容采样 / JSON 模式透传(仅 payload 显式提供时带,保持旧行为零变化)
      ...(responseFormat ? { response_format: responseFormat } : {}),
      ...(temperature !== null ? { temperature } : {}),
      ...(topP !== null ? { top_p: topP } : {}),
      ...(maxTokens !== null ? { max_tokens: maxTokens } : {}),
      ...(stop ? { stop } : {}),
    });
    if (!gateway) return json;
    const key = JSON.stringify(thinkExtra);
    const hit = maskedBodies.get(key);
    if (hit !== undefined) return hit;
    const masked = await maskUpstreamBody(gateway, json, workerInfo("chat", model, "/api/chat"));
    if (masked.rejected) { gateReject = masked; return json; }
    maskedBodies.set(key, masked.body);
    return masked.body;
  }

  const buildUpstreamOptions = async (thinkExtra) => ({
    method: "POST",
    headers: {
      ...(apiKey ? { "Authorization": `Bearer ${apiKey}` } : {}), // BYO 本地端点可无鉴权
      "Content-Type": "application/json",
    },
    body: await bodyFor(thinkExtra),
  });
  const upstreamOptions = await buildUpstreamOptions(activeThinkParams);
  if (gateReject !== null) return resp(gateReject.message, "text/plain; charset=utf-8", gateReject.status);
  // 524 修复：思考模式首字节可能需 30~60s，fetch 超时从 20s 延长到 90s
  // 内核非流式(agent 循环)整段返回也可能偏慢,给 60s
  // 4.82: 超时判断同样不再绑定 fast —— 免费档开思考也需要长超时,否则首字节未到就被 20s 掐断
  // 首字节预算按渠道数据取 max —— NIM 免费档冷启动实测 38s,20s 会自我掐断
  // (渠道注册表 provider.ttfbTimeoutMs;见 src/model/providers.js)
  const baseUpstreamTimeout = thinking === "enabled" ? 90000 : (!wantStream ? 60000 : 20000);
  const upstreamTimeout = Math.max(baseUpstreamTimeout, Number(provider.ttfbTimeoutMs) || 0);
  let upstream = await fetchWithTimeout(endpoint, upstreamOptions, upstreamTimeout);
  // 4.82 容错:上游不认思考参数时(典型 400 invalid request)去掉该参数重试一次,
  // 让"开了思考"最多退化成"思考未生效",而不是整个请求挂掉(尤其免费档 NIM)。
  // The retry builds a different body (`thinkExtra` is now {}), so it is masked on its own — the
  // same bridge, which keeps placeholders deterministic and thus restorable. A refusal detected on
  // this path answers here instead of being overwritten by the retry's response.
  if (!upstream.ok && upstream.status === 400 && Object.keys(activeThinkParams).length) {
    thinkingDowngraded = true;
    activeThinkParams = {};
    upstream = await fetchWithTimeout(endpoint, await buildUpstreamOptions(activeThinkParams), upstreamTimeout);
    if (gateReject !== null) return resp(gateReject.message, "text/plain; charset=utf-8", gateReject.status);
  }
  // 4.69 G1: DeepSeek 系统繁忙(429/503,对应 insufficient_system_resource)自动重试一次
  if (provider.retryOnBusy && (upstream.status === 429 || upstream.status === 503)) {
    await new Promise((r) => setTimeout(r, 800));
    upstream = await fetchWithTimeout(endpoint, await buildUpstreamOptions(activeThinkParams), upstreamTimeout);
    if (gateReject !== null) return resp(gateReject.message, "text/plain; charset=utf-8", gateReject.status);
  }

  if (!upstream.ok) {
    // 不再回显上游错误原文(理由同 summarize 路径) —— 只回状态码。
    // 例外:上游 404/400 且原话里带 model = 「模型已下线/不存在」——
    // 这是用户真实遇到的那类 404 的通用形态(历史模型 id 过白名单但上游已删)。归类成可操作错误,
    // 前端凭它挂「选择新模型」自愈按钮;其余错误仍只回状态码。
    let _bodyText = "";
    try { _bodyText = await upstream.clone().text(); } catch (e) { swallow("worker.chat", e); }
    if ((upstream.status === 404 || upstream.status === 400) && /model/i.test(_bodyText)) {
      return resp(
        JSON.stringify({ error: `模型「${model}」在当前渠道不存在或已下线（上游 ${upstream.status}）。请选择新模型。`, code: "model_not_found" }),
        "application/json; charset=utf-8",
        400
      );
    }
    return resp(
      `Upstream error ${upstream.status}`,
      "text/plain; charset=utf-8",
      502
    );
  }

  const ttfb = Date.now() - startTime;

  // 内核 agent 循环: 非流式 → 原样回传上游完整 JSON(含 choices[].message.tool_calls),
  // 供前端 runAgentLoop 解析工具调用;不走 SSE 心跳包装。
  if (!wantStream) {
    const data = await upstream.json().catch(() => null);
    if (!data) {
      return resp("Upstream returned invalid JSON", "text/plain; charset=utf-8", 502);
    }
    if (_dbg) { data._debug = _dbg; } // dev 回显(非流式/agent 路径)
    // Put the masked values back before the caller sees them. A whole reply is restored
    // synchronously; a failure returns the body as it is (the bridge's own fail-open contract).
    let outBody = JSON.stringify(data);
    if (gateway) outBody = gateway.onResponse(outBody);
    return resp(outBody, "application/json; charset=utf-8", 200, {
      "X-TTFB-Ms": String(ttfb),
      "X-Model": model,
      "X-Mode": mode,
      "X-Thinking": provider.supportsThinking ? (thinkingDowngraded ? thinking + "-downgraded" : thinking) : "n/a",
      "X-Upstream": provider.label,
    });
  }

  const streamHeaders = {
    "Content-Type": "text/event-stream; charset=utf-8",
    "Cache-Control": "no-cache, no-transform",
    "Connection": "keep-alive",
    "X-TTFB-Ms": String(ttfb),
    "X-Model": model,
    "X-Mode": mode,
    "X-Thinking": provider.supportsThinking ? (thinkingDowngraded ? thinking + "-downgraded" : thinking) : "n/a",
    "X-Upstream": provider.label,
    "X-Stream-Mode": "passthrough",
  };
  // CF Workers 免费版 CPU 极紧；默认不要用 JS 逐 chunk 包装/搬运 SSE。
  // 普通聊天直接把 upstream.body 原样返回，避免长文输出时 read/enqueue/heartbeat 累计 CPU 导致截断。
  // 只有 Dev Panel 显式请求 X-Debug-Stream: 1 时，才启用旧包装，以便注入 __dbg__ 与心跳/错误探针。
  const debugStream = request.headers.get("X-Debug-Stream") === "1" && debugEcho;
  if (!debugStream) {
    return new Response(upstream.body, {
      status: 200,
      headers: streamHeaders,
    });
  }

  const _debugPrefix = _dbg ? (": __dbg__ " + JSON.stringify(_dbg).replace(/\r?\n/g, " ") + "\n\n") : "";
  return new Response(streamWithHeartbeat(upstream.body, _debugPrefix), {
    status: 200,
    headers: {
      ...streamHeaders,
      "X-Stream-Mode": "debug-wrapper",
    },
  });
}
