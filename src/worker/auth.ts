// src/worker/auth.ts — 访问码鉴权、CHAT_MODE 三态、私密解锁闸门与 /api/unlock。
import { resp } from "./http.ts";

// ────────────────────────────
// 鉴权 + 解锁
// ────────────────────────────
// checkAuth: 校验 Authorization: Bearer <password> header
//   返回 null  = 没带 header（"软"模式：调用方决定是否放行）
//   返回 false = 带了 header 但密码不对（一律 401）
//   返回 true  = 校验通过
// /api/chat 和 /api/summarize：带 header 必须对；没带时由 CHAT_MODE 决定放行/拒绝
//   CHAT_MODE=open    → 旧行为（没带放行；不推荐公网部署）
//   CHAT_MODE=byo     → 没带访问码必须自带 payload.customProvider，否则 403
//   CHAT_MODE=private → 没带访问码一律 401
// /sync GET/PUT：必须 true，其余一律 401（同步强制密码保护）
export function checkAuth(request: Request, env: Env): boolean | null {
  const auth = request.headers.get("Authorization") || "";
  const m = auth.match(/^Bearer\s+(.+)$/);
  const provided = m ? m[1].trim() : "";
  if (!provided) return null;
  const expected = (env.CHAT_PASSWORD || "").trim(); // 两边都 trim,避免 secret 末尾换行/空格导致永远不匹配
  if (!expected) return false;
  return provided === expected;
}

// CHAT_MODE 三态（用 wrangler secret put CHAT_MODE 切换；未设=open 兼容旧部署）
export function chatMode(env: Env): string {
  const m = String((env && env.CHAT_MODE) || "open").trim().toLowerCase();
  return (m === "private" || m === "byo") ? m : "open";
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
  return !!t && t === expected; // 纯令牌制:只认前端解锁后带的 unlockToken,伪装态对所有人都干净
}

// 访问码校验端点。前端连点版本号 7 下 → 弹"访问码"框 → POST /api/unlock { token }。
// 通过返回 { ok:true },前端写入 cfw_unlocked_v1 并保存 token 供后续 /api/chat 带 unlockToken。
// 失败仅返回 { ok:false },不回传任何 NSFW 字样(前端只抖一下,不暴露用途)。
// 增加 GET —— 只回 { configured }。未配 CHAT_PASSWORD 的部署(公开版默认)以前会让
// 用户对着一个永远不会成功的框输密码,没有任何解释;设置页凭这个布尔值直接写明"没配访问码"。
// 只暴露"有没有配"这一位,不暴露值,也不改变 POST 的 401 语义。
export async function handleUnlock(request: Request, env: Env): Promise<Response> {
  const expected = (env.CHAT_PASSWORD || "").trim(); // 两边都 trim,避免 secret 末尾换行/空格导致解锁永远失败
  if (request.method === "GET") {
    return resp(JSON.stringify({ configured: !!expected }), "application/json; charset=utf-8", 200);
  }
  let body;
  try { body = await request.json(); } catch { body = {}; }
  const token = (body && typeof body.token === "string") ? body.token.trim() : "";
  const ok = !!expected && token === expected;
  return resp(JSON.stringify({ ok, configured: !!expected }), "application/json; charset=utf-8", ok ? 200 : 401);
}
