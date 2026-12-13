// src/worker/auth.ts — 访问码鉴权、CHAT_MODE 三态、私密解锁闸门与 /api/unlock。
import { resp } from "./http.ts";

// ────────────────────────────
// 恒定时间比较
// ────────────────────────────
// Constant-time comparison for the access code. Three call sites used to do a plain `===`,
// which returns at the first differing byte and therefore leaks — through response timing —
// how many leading bytes a guess got right; that is enough to recover the code character by
// character over enough requests.
//
// This helper always runs the full loop and never returns early:
//   · the length difference is folded into the accumulator up front (a mismatch in length can
//     never be "fixed" by equal bytes), and the loop runs over the longer input, reading 0 for
//     the exhausted side — so the work is the same whatever the first differing index is;
//   · the accumulator ORs every byte difference and is inspected only once, at the end.
// Bytes (not UTF-16 units) are compared, so multi-byte characters are weighed by real length.
// Limitation worth naming: the loop length is max(len(guess), len(secret)), so a caller who
// controls one side still learns the secret's length order of magnitude — but not its content.
// 导出给同 Worker 内的其他鉴权点复用(src/image-routes.ts 的 checkSync),只有一份实现。
export function timingSafeEqual(a: string, b: string): boolean {
  const ea = new TextEncoder().encode(a);
  const eb = new TextEncoder().encode(b);
  let diff = ea.length ^ eb.length; // non-zero already if the lengths differ
  const n = ea.length > eb.length ? ea.length : eb.length;
  for (let i = 0; i < n; i++) {
    const x = i < ea.length ? ea[i] : 0;
    const y = i < eb.length ? eb[i] : 0;
    diff |= x ^ y;
  }
  return diff === 0;
}

// ────────────────────────────
// 鉴权 + 解锁
// ────────────────────────────
// checkAuth: 校验 Authorization: Bearer <password> header
//   返回 null  = 没带 header（"软"模式：调用方决定是否放行）
//   返回 false = 带了 header 但密码不对（一律 401）
//   返回 true  = 校验通过
// /api/chat 和 /api/summarize：带 header 必须对；没带时由 CHAT_MODE 决定放行/拒绝
//   CHAT_MODE=open    → 旧行为（没带放行；不推荐公网部署）
//   CHAT_MODE=byo     → 没带访问码必须自带 payload.customProvider，否则 403（未设置时的默认）
//   CHAT_MODE=private → 没带访问码一律 401（必须配 CHAT_PASSWORD，否则降级为 byo）
// /sync GET/PUT：必须 true，其余一律 401（同步强制密码保护）
export function checkAuth(request: Request, env: Env): boolean | null {
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/);
  const provided = m ? m[1].trim() : "";
  if (!provided) return null;
  const expected = (env.CHAT_PASSWORD || "").trim(); // 两边都 trim,避免 secret 末尾换行/空格导致永远不匹配
  if (!expected) return false;
  return timingSafeEqual(provided, expected);
}

// CHAT_MODE 三态（用 wrangler secret put CHAT_MODE 切换；未设 = byo）
//   未设置 / 写了不认识的值 → byo：访客必须自带 payload.customProvider，匿名白嫖不了 Token。
//   显式 open 仍然放行匿名请求（向后兼容，老部署把它写进 secret 就不受影响）——只是不再当默认值。
//   private 必须同时配 CHAT_PASSWORD，否则见下方降级（防死锁）。
export function chatMode(env: Env): string {
  const raw = String((env && env.CHAT_MODE) || "").trim().toLowerCase();
  const m = (raw === "open" || raw === "private" || raw === "byo") ? raw : "byo";
  // 防死锁：private 的门是 CHAT_PASSWORD —— 没配密码时 handleUnlock 恒 401，站点会彻底不可用
  // （既进不来、也没法解锁）。这种情况降到 byo：仍然挡住匿名白嫖，但自带 Key 的访客还能用，
  // 所有者也就还有机会进设置页去补密码。宁可少一道门，也不能把所有人锁在门外。
  if (m === "private" && !String((env && env.CHAT_PASSWORD) || "").trim()) return "byo";
  return m;
}
export function hasCustomProvider(payload: { customProvider?: Record<string, unknown> } | null | undefined): boolean {
  const cp = payload && payload.customProvider;
  if (!cp || typeof cp !== "object") return false;
  return !!(String(cp.endpoint || "").trim() && String(cp.apiKey || "").trim());
}
export function privateOnlyResp(): Response {
  return resp(JSON.stringify({ error: "本站只允许持有访问码的用户使用。", code: "private_mode" }), "application/json; charset=utf-8", 401);
}
export function byoRequiredResp(): Response {
  return resp(JSON.stringify({ error: "访客模式：请先在 设置 → 模型 API 新增自己的渠道并填写 API Key。", code: "byo_required" }), "application/json; charset=utf-8", 403);
}

// 私密解锁闸门 —— 站点默认锁定(正经态),只有证明掌握访问码才解锁；解锁只决定「注入哪一套注册表」(bases/ vs neutrals/)。
// 复用 CHAT_PASSWORD;纯令牌制:只认 payload.unlockToken(Bearer 通道已移除,早期注释中的
// "Authorization Bearer 任一命中即解锁"描述的是已废弃的旧实现)。
// 未设 CHAT_PASSWORD 时一律视为锁定(安全默认,避免裸站泄露)。
export function isUnlocked(request: Request, env: Env, payload: { unlockToken?: unknown } | null | undefined): boolean {
  const expected = (env.CHAT_PASSWORD || "").trim(); // 两边都 trim,避免 secret 末尾换行/空格导致闸门永远判锁
  if (!expected) return false;
  const t = (payload && typeof payload.unlockToken === "string") ? payload.unlockToken.trim() : "";
  return !!t && timingSafeEqual(t, expected); // 纯令牌制:只认前端解锁后带的 unlockToken,伪装态对所有人都干净
}

// ────────────────────────────
// /api/unlock 失败限速
// ────────────────────────────
// 为什么要有：POST /api/unlock 是唯一"能用一串猜测换一次比对"的端点。恒定时间只是让
// 单次比较不泄漏前缀，拦不住在线穷举 —— 必须限制单位时间内的失败次数。
// 复用已有的 TAVERN_SYNC(KV) 绑定，不新增 binding：
//   键 = "auth:unlock:fail:<客户端 IP>"，值 = "<失败次数>:<窗口结束的 epoch ms>"。
//   窗口 10 分钟；窗口内失败满 10 次即对该 IP 返回 429 + Retry-After，直到窗口结束。
// 已知取舍（都是有意为之，不是缺陷）：
//   · 按 IP 而不是全局计数：全局计数会被任何人用 10 次错密码把所有者锁在门外。
//   · KV 是最终一致的：并发请求可能读到旧计数，实际允许的失败次数会略高于 10。这是
//     "有界、廉价、不需要 Durable Object" 的代价；要做严格计数就得引入 DO，另议。
//   · KV 读写失败一律放行（fail-open）：限速是加固，不是闸门，不能因为存储抖动就让
//     合法用户永远进不了门；真正的秘密仍然是 CHAT_PASSWORD。
//   · 成功一次即清空该 IP 的计数，正常用户不会因为历史失败被误伤。
const UNLOCK_MAX_FAILURES = 10;
const UNLOCK_WINDOW_MS = 10 * 60 * 1000;
const UNLOCK_KEY_PREFIX = "auth:unlock:fail:";

// Cloudflare 总会带 CF-Connecting-IP；本地 wrangler dev / 反向代理下退到 X-Forwarded-For。
function unlockClientKey(request: Request): string {
  const h = request.headers.get("CF-Connecting-IP") || request.headers.get("X-Forwarded-For") || "unknown";
  const ip = String(h).split(",")[0].trim() || "unknown";
  return UNLOCK_KEY_PREFIX + ip;
}

// 读计数。返回 { n, resetAt }；窗口已过期或读失败都当作"从零开始的新窗口"。
async function readUnlockFails(env: Env, key: string): Promise<{ n: number; resetAt: number }> {
  const now = Date.now();
  const fresh = { n: 0, resetAt: now + UNLOCK_WINDOW_MS };
  const kv = env.TAVERN_SYNC;
  if (!kv) return fresh;
  try {
    const raw = await kv.get(key);
    if (!raw) return fresh;
    const parts = String(raw).split(":");
    const n = Number(parts[0]);
    const resetAt = Number(parts[1]);
    if (!Number.isFinite(n) || !Number.isFinite(resetAt) || resetAt <= now) return fresh;
    return { n: n > 0 ? n : 0, resetAt };
  } catch {
    return fresh;
  }
}

// 记一次失败。ttl 跟窗口对齐，键自动过期 —— 不需要单独的清理任务。
async function bumpUnlockFails(env: Env, key: string, state: { n: number; resetAt: number }): Promise<void> {
  const kv = env.TAVERN_SYNC;
  if (!kv) return;
  const next = state.n + 1;
  const ttlSec = Math.max(60, Math.ceil((state.resetAt - Date.now()) / 1000));
  try {
    await kv.put(key, next + ":" + state.resetAt, { expirationTtl: ttlSec });
  } catch { /* 限速是加固：写不进去也不能让解锁端点失败 */ }
}

async function clearUnlockFails(env: Env, key: string): Promise<void> {
  const kv = env.TAVERN_SYNC;
  if (!kv) return;
  try { await kv.delete(key); } catch { /* 同上 */ }
}

// 访问码校验端点。前端连点版本号 7 下 → 弹"访问码"框 → POST /api/unlock { token }。
// 通过返回 { ok:true },前端写入 cfw_unlocked_v1 并保存 token 供后续 /api/chat 带 unlockToken。
// 失败仅返回 { ok:false },不回传任何 NSFW 字样(前端只抖一下,不暴露用途)。
// 增加 GET —— 只回 { configured }。未配 CHAT_PASSWORD 的部署(公开版默认)以前会让
// 用户对着一个永远不会成功的框输密码,没有任何解释;设置页凭这个布尔值直接写明"没配访问码"。
// 只暴露"有没有配"这一位,不暴露值,也不改变 POST 的 401 语义。
// 限速只作用于 POST 的失败路径:GET 不比对任何秘密,而且设置页要能读到 configured。
export async function handleUnlock(request: Request, env: Env): Promise<Response> {
  const expected = (env.CHAT_PASSWORD || "").trim(); // 两边都 trim,避免 secret 末尾换行/空格导致解锁永远失败
  if (request.method === "GET") {
    return resp(JSON.stringify({ configured: !!expected }), "application/json; charset=utf-8", 200);
  }
  let body;
  try { body = await request.json(); } catch { body = {}; }
  const token = (body && typeof body.token === "string") ? body.token.trim() : "";
  // 未配访问码：没有可猜的秘密,直接按原语义 401,不写限速状态(公开部署别为它付 KV 写)。
  if (!expected) {
    return resp(JSON.stringify({ ok: false, configured: false }), "application/json; charset=utf-8", 401);
  }

  const limitKey = unlockClientKey(request);
  const fails = await readUnlockFails(env, limitKey);
  if (fails.n >= UNLOCK_MAX_FAILURES) {
    // 超额时不比对令牌:响应与猜测内容无关,否则限速只是换了个状态码的字典。
    const retryAfter = Math.max(1, Math.ceil((fails.resetAt - Date.now()) / 1000));
    return resp(
      JSON.stringify({ ok: false, configured: true, code: "unlock_rate_limited", error: "访问码尝试次数过多，请稍后再试。", retryAfter }),
      "application/json; charset=utf-8",
      429,
      { "Retry-After": String(retryAfter) }
    );
  }

  const ok = timingSafeEqual(token, expected);
  if (ok) {
    await clearUnlockFails(env, limitKey);
    return resp(JSON.stringify({ ok: true, configured: true }), "application/json; charset=utf-8", 200);
  }
  await bumpUnlockFails(env, limitKey, fails);
  return resp(JSON.stringify({ ok: false, configured: true }), "application/json; charset=utf-8", 401);
}
