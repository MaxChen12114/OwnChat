/* 工具页共用的全局端口 (tooling/bundles/page-ports.ts) — 四个工具页 ESM 源的公共依赖
   ─────────────────────────────────────────────────────────────
   为什么单独一份：四个工具页不只靠自己的 DOM，还要从同源前置 script 取能力，公共的只有四样：

     1. propOf —— 从一个 unknown 上读一个属性，写法与 services/data/chat-stream.ts 同一条纪律；
        后面三样都建在它上面。
     2. messageOf —— 把抛出物变成可拼进文案的字符串。四个页面原来各写一遍
        `(e && e.message) || e`，现在只有一份（语义逐字相同，见函数注释）。
     3. modelEntryOf / modelListOf —— `/config.js` 下发的模型名单。它是拼出来的脚本，形状不可信，
        所以只认字符串 id：非字符串 id 的畸形条目直接丢弃（原实现会把它当对象键留下，但
        config.js 只发字符串 id，这条分支不可达）；label 缺失时回落 id。页面各自的回落名单、
        去重与占位模型过滤留在页面自己手里 —— 那些规则每页不同，收上来就会变成「一个函数三种语义」。
     4. chatStreamOf / isChatStream —— `window.chatStreamSvc.call`。它的 Window 声明归
        services/chat/app 切片（那份只声明了引擎自己用的 readSse），改别人的声明不是本批的权限，
        也不该为了让页面过类型检查去改请求形状；类型谓词把同一对象收窄成「本页真正调用的那一个
        成员」，与 services/data/agent-workspace/deps.ts 的 isDbFacade 同一写法 —— 谓词是
        「运行时确实有这个函数」的证明，不是类型断言；谓词为假时调用点走原来的报错分支。

   一句话：这里只放「四个页面读同一个全局的同一套规矩」，页面自己的产品规则一概不收。
   @module tooling/bundles/page-ports */

declare global {
  interface Window {
    /** `/config.js` 下发的快速档模型名单；与 APP_MODELS_FREE 一样是不可信数据，读方自行收窄。 */
    APP_MODELS_FAST?: unknown;
  }
}

/** 从一个 unknown 上读属性；非对象一律读不到（不抛错，不假设形状）。 */
export function propOf(value: unknown, key: string): unknown {
  if (value === null || typeof value !== "object") return undefined;
  const entries = Object.entries(value);
  for (let i = 0; i < entries.length; i++) if (entries[i][0] === key) return entries[i][1];
  return undefined;
}

/**
 * 把一个抛出物变成可拼进文案的字符串：有 message 就取 message，否则整体 String。
 * 与页面原来那句 `(e && e.message) || e` 逐字同义 —— 连 `new Error("")` 也会落到
 * Error 自身的 toString（"Error"），因为空 message 是假值。
 */
export function messageOf(value: unknown): string {
  const message = propOf(value, "message");
  if (message) return String(message);
  return String(value);
}

/** 名单里的一条模型，归一后的形状（下拉与节点的唯一消费形状）。 */
export interface ModelEntry {
  id: string;
  label: string;
}

/**
 * 读一条名单条目：字符串按 id=label，对象取 id/label。
 * @param raw - `/config.js` 下发的原始条目（形状不可信）。
 * @returns 归一后的条目；缺 id 或 id 不是字符串时返回 null（调用点按「无效条目」跳过）。
 */
export function modelEntryOf(raw: unknown): ModelEntry | null {
  if (typeof raw === "string") return raw === "" ? null : { id: raw, label: raw };
  if (!raw || typeof raw !== "object") return null;
  const id = propOf(raw, "id");
  if (typeof id !== "string" || id === "") return null;
  const label = propOf(raw, "label");
  return { id: id, label: label ? String(label) : id };
}

/** `/config.js` 的一份名单（不是数组或空数组时按「没下发」处理，调用点自行回落）。 */
export function modelListOf(raw: unknown): unknown[] {
  return Array.isArray(raw) && raw.length ? raw : [];
}

/** `chatStreamSvc.call` 的入参：services/data/chat-stream.ts 的 ChatStreamOpts 里本页会传的子集。 */
export interface ChatCallOpts {
  profile?: string;
  mode?: string;
  model?: string;
  system?: string;
  user?: string;
  unlock?: boolean;
  unlockToken?: string;
  persona?: boolean;
  signal?: AbortSignal;
  onDelta?: (full: string) => void;
}

/** 流式对话端口：本页只用 call（readSse 归引擎自己用）。 */
export interface ChatStreamPort {
  call(opts: ChatCallOpts): Promise<string>;
}

/**
 * `window.chatStreamSvc` 是否可当端口用。
 * 共享声明里那个 Window 成员只有 readSse（引擎用的那一面），这里是同一对象的另一面。
 */
export function isChatStream(value: unknown): value is ChatStreamPort {
  if (!value || typeof value !== "object") return false;
  return typeof propOf(value, "call") === "function";
}

/**
 * 取流式对话端口。chat-stream.js 是三个工具页 head 里的前置 script，缺失时这里给出可读错误
 * （原实现是调用点上的 TypeError: ... is not a function，两者都在发请求之前就停住）。
 */
export function chatStreamOf(source: unknown): ChatStreamPort {
  if (!isChatStream(source)) throw new Error("chat-stream 未装载：window.chatStreamSvc.call 不可用");
  return source;
}
