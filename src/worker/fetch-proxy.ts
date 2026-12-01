// src/worker/fetch-proxy.ts — GET/POST /api/fetch：AgentReach 兜底代理。
// 内网/自引用/逐跳跳转都复查；本站凭据绝不外发。
import { resp, fetchWithTimeout } from "./http.ts";
import { isPrivateHost } from "../net-guard.ts";
import { swallow } from "../swallow.ts";

// AgentReach 兜底代理 —— 网页侧 safeFetch 直连被 CORS/混合内容挡时,
// 降级到 GET /api/fetch?url=<encoded>。worker 服务端代发(无 CORS/GFW),原样回传 body,
// 并补 Access-Control-Allow-Origin:* 让网页可读。带超时,避免吊死 worker。仅放行 http/https,
// 转发原始方法/头/体(剔除 Host / CF 专属头 / content-length)。
export async function handleFetchProxy(request: Request): Promise<Response> {
  const reqUrl = new URL(request.url);
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,POST,HEAD,OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  const target = reqUrl.searchParams.get("url");
  if (!target) return resp("Missing ?url=", "text/plain; charset=utf-8", 400);
  let targetUrl;
  try { targetUrl = new URL(target); } catch { return resp("Bad url", "text/plain; charset=utf-8", 400); }
  if (targetUrl.protocol !== "http:" && targetUrl.protocol !== "https:") {
    return resp("Only http/https allowed", "text/plain; charset=utf-8", 400);
  }
  if (isPrivateHost(targetUrl.hostname)) {
    return resp("Blocked: private/reserved address", "text/plain; charset=utf-8", 400);
  }
  // 自引用拦截 —— worker 子请求自己的 host 等于「自己抓自己」，Cloudflare 直接掐断
  // （实测还连带外部跳板一起被识别拒绝，agent 会误判成「网断了」）。这里给出明确指引：
  // 站内资源用同源相对路径读（客户端直读，不经本代理）；读上游源码用公开仓库的 raw 地址。
  if (targetUrl.host === reqUrl.host) {
    return resp(
      "Blocked: this is the site's own address; the worker cannot fetch itself. " +
      "Use same-origin relative paths instead (e.g. fetch_page(\"/js/text/engine/app.js\")) — the page reads them directly. " +
      "本站自身地址请用同源相对路径读取；上游源码可读 https://raw.githubusercontent.com/MaxChen12114/OwnChat/main/<path>。",
      "text/plain; charset=utf-8", 400);
  }
  // 转发原始请求头,剔除会泄露 worker 或干扰上游的头
  const fwd = new Headers();
  for (const [k, v] of request.headers) {
    const lk = k.toLowerCase();
    if (lk === "host" || lk === "content-length" || lk.startsWith("cf-") ||
        lk === "x-forwarded-for" || lk === "x-forwarded-proto" || lk === "x-real-ip" ||
        // 本站凭据绝不外发 —— auth.js 会给所有 /api/* 注入 Bearer 主密码,
        // 浏览器同源请求还自动带 Cookie;代理到第三方站点必须剔除(审查 P0)
        lk === "authorization" || lk === "cookie" || lk === "x-sync-token") continue;
    fwd.set(k, v);
  }
  if (!fwd.has("User-Agent")) fwd.set("User-Agent", "Mozilla/5.0 (compatible; OwnChatBot/1.0)");
  // 显式 RequestInit：body 在下面按方法补，字面量推断会把它当成不存在的属性。
  const init: RequestInit = { method: request.method === "POST" ? "POST" : "GET", headers: fwd, redirect: "manual" };
  if (init.method === "POST") { try { init.body = await request.text(); } catch (e) { swallow("worker.fetch-proxy", e); } }
  // redirect:"manual" 逐跳复查 —— 默认 follow 时 302→内网/自引用会绕过上面的闸
  // (net-guard 的检查只看初始 URL)。最多跟 3 跳,每跳都过私网/自引用/协议检查。
  let upstream: Response | null = null;
  let hopUrl = targetUrl;
  for (let hop = 0; hop < 4; hop++) {
    upstream = await fetchWithTimeout(hopUrl.toString(), init, 20000);
    if (upstream.status < 300 || upstream.status >= 400) break;
    const loc = upstream.headers.get("Location");
    if (!loc) break;
    let next;
    try { next = new URL(loc, hopUrl); } catch { break; }
    if (next.protocol !== "http:" && next.protocol !== "https:") break;
    if (isPrivateHost(next.hostname)) {
      return resp("Blocked: redirect to private/reserved address", "text/plain; charset=utf-8", 400);
    }
    if (next.host === reqUrl.host) {
      return resp("Blocked: redirect back to this site", "text/plain; charset=utf-8", 400);
    }
    hopUrl = next;
  }
  // 流式透传 —— 旧版 arrayBuffer 整段进内存,开放代理下可被用于
  // 中转大文件打爆 Worker 内存(聊天流 4.83 已因同款教训改透传)
  const ct = upstream.headers.get("Content-Type") || "application/octet-stream";
  return new Response(upstream.body, {
    status: upstream.status,
    headers: {
      "Content-Type": ct,
      "Access-Control-Allow-Origin": "*",
      "Access-Control-Expose-Headers": "*",
      "Cache-Control": "no-store",
    },
  });
}
