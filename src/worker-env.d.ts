// src/worker-env.d.ts — Worker 运行环境的最小 ambient 声明
// ─────────────────────────────────────────────────────────────
// 2026-11-30: src/ 手写源码从 .js 迁到 .ts，进 tooling/typecheck 的类型闸之后才有这一层。
// 为什么手写而不装 @cloudflare/workers-types：
//   · 这里只用得到 binding 极小的一面（KV 的 get/put/delete、D1 的 prepare/bind/all/first/run/batch、
//     ASSETS.fetch），整包类型还要求把 lib 从 DOM 换掉 —— 浏览器切片在同一个 tsconfig 里，换 lib 是给
//     它们埋雷；
//   · 手写声明刻意**只列真实用到的 binding 名**：`env.DEEPSEEK_API_KY` 这种拼错的字段 tsc 当场报错。
//     用字符串索引签名兜底会把这个能力抹掉，所以这里没有索引签名。
// 纪律：本文件禁止出现 any / as 断言 / 抑制注释 —— 类型逃逸闸按文件计数，.d.ts 也在扫描面内。
// 改了 wrangler.toml 的 binding（[[kv_namespaces]] / [[d1_databases]] / [assets]）或新增 secret，
// 必须同步这里；否则 Worker 里读到的字段名就是「隐式 any」，写错了也绿。

/** Cloudflare 静态资产 / Service binding：Worker 只用到 fetch(request) 这一面。 */
interface Fetcher {
  fetch(request: Request): Promise<Response>;
}

/** KV namespace：Worker 只做整段 blob 的读/写/删（同步通道）+ 限流计数键的带 TTL 写入。 */
interface KVNamespace {
  get(key: string): Promise<string | null>;
  /** options.expirationTtl（秒）：只给 /api/unlock 的失败计数键用，让它随窗口自动回收。 */
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
  delete(key: string): Promise<void>;
}

/** D1 的一次语句结果。results 是行对象数组；meta.changes 供 tx 汇总。 */
interface D1ResultSet {
  results?: Array<Record<string, unknown>>;
  meta?: { changes?: number };
}

interface D1PreparedStatement {
  bind(...values: unknown[]): D1PreparedStatement;
  all(): Promise<D1ResultSet>;
  first(): Promise<Record<string, unknown> | null>;
  run(): Promise<D1ResultSet>;
}

interface D1Database {
  prepare(sql: string): D1PreparedStatement;
  batch(statements: D1PreparedStatement[]): Promise<D1ResultSet[]>;
}

/** Worker 执行的第三个参数；目前只用到 waitUntil（chat_events 的裁剪）。 */
interface ExecutionContext {
  waitUntil(promise: Promise<unknown>): void;
  passThroughOnException?(): void;
}

/**
 * providers 的 keyEnv 只能指向这些 secret —— 渠道表里写错名字 tsc 会报。
 *
 * GATEWAY_REDACT_KEY is deliberately NOT part of this union: it is the gateway's HMAC key (the
 * stable fingerprint behind each mask placeholder), not a model provider's API key. Putting it in
 * the channel table would offer it as a selectable credential for an upstream model.
 */
type EnvSecretKey = "DEEPSEEK_API_KEY" | "NVIDIA_API_KEY" | "AMD_API_KEY";

/**
 * wrangler.toml 与 `wrangler secret put` 提供的全部绑定/变量。
 * 统一 optional：本地 wrangler dev、测试台与未配置 secret 的部署都会缺其中一部分，
 * 代码里本来就用 `if (!env.X)` 做降级 —— 类型如实反映这件事。
 */
interface Env {
  // [assets]
  ASSETS?: Fetcher;
  // secrets / vars
  CHAT_MODE?: string;
  CHAT_PASSWORD?: string;
  RUNTIME_PROFILE?: string;
  DEEPSEEK_API_KEY?: string;
  DEEPSEEK_SEARCH_API_KEY?: string;
  NVIDIA_API_KEY?: string;
  AMD_API_KEY?: string;
  EXA_API_KEY?: string;
  /**
   * Gateway mask key: 32 bytes, base64. When set, non-stream requests to built-in providers run
   * through the masking gateway (secrets, personal data). Unset = no masking, behaviour unchanged.
   * Not a channel credential, see EnvSecretKey above.
   */
  GATEWAY_REDACT_KEY?: string;
  // [[kv_namespaces]]
  TAVERN_SYNC?: KVNamespace;
  // [[d1_databases]]
  TAVERN_EVENTS?: D1Database;
  // remote-desk（/api/pc/*）
  PC_TUNNEL_URL?: string;
  PC_ACCESS_CLIENT_ID?: string;
  PC_ACCESS_CLIENT_SECRET?: string;
  PC_TOKEN?: string;
}
