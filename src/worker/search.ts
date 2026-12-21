// src/worker/search.ts — 服务端搜索：Exa / DeepSeek / DuckDuckGo / Bing RSS 四路同构。
import { resp, fetchWithTimeout } from "./http.ts";
import { swallow } from "../swallow.ts";

/** 搜索结果统一形状（Exa / DeepSeek / DDG / Bing 四路同构）。 */
interface SearchItem {
  title: string;
  url: string;
  snippet: string;
}

interface SearchResult {
  ok?: boolean;
  error?: string;
  source?: string;
  query?: string;
  results?: SearchItem[];
}

interface SearchOpts {
  n?: number;
  deep?: boolean;
}

/**
 * The DeepSeek search key: the dedicated search key first, the chat key as the fallback. This is
 * the one place the pair is spelled, shared by searchViaDeepSeek and the availability probe.
 */
export function deepSearchKey(env: Env | null | undefined): string {
  if (!env) return "";
  return ((env.DEEPSEEK_SEARCH_API_KEY || env.DEEPSEEK_API_KEY) || "").trim();
}

/**
 * Whether any paid deep-search backend has a key configured: DeepSeek search (preferred — cheaper
 * per call, and it accepts the chat key as a fallback) or Exa. The chat round loop and runSearch
 * must agree on this answer, or a deployment that only configures DeepSeek would expose the deep
 * switch and then silently downgrade every query to the free tier.
 */
export function deepSearchAvailable(env: Env | null | undefined): boolean {
  if (!env) return false;
  return !!deepSearchKey(env) || !!(env.EXA_API_KEY || "").trim();
}

// Exa 搜索后端 —— 服务端搜索 API(x-api-key 鉴权,不按 IP 封)。
// 网页端没有桌面那条「住宅 IP 原生直连」兜底,DDG html 又对 Cloudflare 数据中心出口 IP 屏蔽/限速,
// 故网页 web_search 在 Worker 侧优先走 Exa,真正把搜索做稳。返回与 DDG 分支同构的
// { ok, source:"exa", query, results:[{title,url,snippet] };失败/未配 key 返回 null,交给下面 DDG 降级。
export async function searchViaExa(env: Env, q: string, n: number): Promise<SearchResult | null> {
  try {
    const upstream = await fetchWithTimeout("https://api.exa.ai/search", {
      method: "POST",
      headers: { "x-api-key": (env.EXA_API_KEY || "").trim(), "Content-Type": "application/json" },
      body: JSON.stringify({
        query: q,
        numResults: n,
        type: "auto",
        contents: { highlights: { numSentences: 2, highlightsPerUrl: 1 }, text: { maxCharacters: 300 } },
      }),
    }, 15000);
    if (!upstream.ok) return null;
    const data = await upstream.json().catch(() => null);
    const items = data && Array.isArray(data.results) ? data.results : null;
    if (!items) return null;
    const results = items.slice(0, n).map(function (it) {
      const snippet = (Array.isArray(it.highlights) && it.highlights.length)
        ? it.highlights.join(" … ")
        : (typeof it.text === "string" ? it.text.trim().slice(0, 300) : "");
      return { title: it.title || it.url || "", url: it.url || "", snippet: snippet };
    }).filter(function (r) { return r.url; });
    return { ok: true, source: "exa", query: q, results: results };
  } catch (e) {
    return null;
  }
}

// DeepSeek 搜索后端 —— /v1/tools/search(Bearer，按次计费 ¥5/1000 次)。
// 与 Exa 同构返回 { ok, source:"deepseek", query, results:[{title,url,snippet}] }；失败/未配 key 返回 null。
export async function searchViaDeepSeek(env: Env, q: string, n: number): Promise<SearchResult | null> {
  const key = deepSearchKey(env);
  if (!key) return null;
  try {
    const upstream = await fetchWithTimeout("https://api.deepseek.com/v1/tools/search", {
      method: "POST",
      headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
      body: JSON.stringify({ query: String(q).slice(0, 128), count: n, need_content: false }),
    }, 15000);
    if (!upstream.ok) return null;
    const data = await upstream.json().catch(() => null);
    const items = data && Array.isArray(data.results) ? data.results : null;
    if (!items) return null;
    const results = items.slice(0, n).map(function (it) {
      const snippet = String(it.snippet || it.summary || "").trim().slice(0, 300);
      return { title: it.title || it.url || "", url: it.url || "", snippet: snippet };
    }).filter(function (r) { return r.url; });
    if (!results.length) return null;
    return { ok: true, source: "deepseek", query: q, results: results };
  } catch (e) {
    return null;
  }
}

// 免费兜底：Bing 的 RSS 搜索端点（不需要 key）。为什么必须有它 —— DDG 的 html 端点
// 对数据中心/共享出口 IP 经常直接 504（实测本机连续 3/3 失败、`lite.duckduckgo.com` 更是完全不可达），
// 只留 DDG 会让「联网搜索」时好时坏。Bing RSS 返回标准 XML，解析十几行就能兜住。
export async function searchViaBingRss(q: string, n: number): Promise<SearchItem[]> {
  try {
    const url = "https://cn.bing.com/search?format=rss&count=" + Math.min(10, n) + "&q=" + encodeURIComponent(q);
    const r = await fetchWithTimeout(url, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "application/rss+xml,application/xml,text/xml",
      },
    }, 15000);
    if (!r.ok) return [];
    const xml = await r.text();
    const strip = (s) => String(s || "")
      .replace(/<!\[CDATA\[([\s\S]*?)\]\]>/g, "$1")
      .replace(/<[^>]+>/g, "")
      .replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&amp;/g, "&")
      .trim();
    const items = [];
    const re = /<item>([\s\S]*?)<\/item>/gi;
    let m;
    while ((m = re.exec(xml)) !== null && items.length < n) {
      const block = m[1];
      const pick = (tag) => {
        const mm = block.match(new RegExp("<" + tag + ">([\\s\\S]*?)</" + tag + ">"));
        return mm ? strip(mm[1]) : "";
      };
      const link = pick("link");
      if (!link) continue;
      items.push({ title: pick("title") || link, url: link, snippet: pick("description") });
    }
    return items;
  } catch (e) { return []; }
}

// /api/search — 服务端搜索。主通道 Exa(env.EXA_API_KEY,服务端 API、不按 IP 封),
// 未配 key 或 Exa 失败时降级到 DDG html 抓取(对 CF 数据中心出口 IP 易被限速)。无 GFW / 无 CORS。
// 等价 Claude Code 的服务端 WebSearch：搜索在 Cloudflare Worker 执行，客户端无需直连境外站。
// 搜索核心抽成 runSearch() —— /api/search 与「普通聊天联网搜索」的工具循环共用同一套后端
// （Exa 可选 + 免费 DDG 兜底），避免两处实现各写一份慢慢漂移。
export async function runSearch(env: Env, q: string, opts?: SearchOpts): Promise<SearchResult> {
  opts = opts || {};
  const n = Math.min(10, Math.max(1, parseInt(String(opts.n || 5), 10) || 5));
  // 默认走免费 DDG；显式深搜时按「DeepSeek → Exa」升级（都按次计费；DeepSeek ≈¥0.005/次更便宜），
  // 任一失败/未配 key 自动降级到免费 DDG/Bing。
  if (opts.deep && env) {
    const ds = await searchViaDeepSeek(env, q, n);
    if (ds && ds.results && ds.results.length) return ds;
    if ((env.EXA_API_KEY || "").trim()) {
      const exa = await searchViaExa(env, q, n);
      if (exa && exa.results && exa.results.length) return exa;
    }
  }
  const ddgUrl = "https://html.duckduckgo.com/html/?q=" + encodeURIComponent(q) + "&kl=cn-zh";
  let html = "";
  let ddgErr = "";
  try {
    const upstream = await fetchWithTimeout(ddgUrl, {
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml",
        "Accept-Language": "zh-CN,zh;q=0.9,en;q=0.8",
      },
    }, 15000);
    // 这里不再直接 return 失败 —— 必须让控制流走到下面的 Bing 兜底
    // （旧写法 DDG 一 504 就整条搜索失败，实测本机 3/3 都这样）。
    if (!upstream.ok) ddgErr = "DDG returned " + upstream.status;
    else html = await upstream.text();
  } catch (e) {
    ddgErr = String(e && e.message ? e.message : e);
  }
  const links = [];
  const linkRe = /class="result__a"[^>]+href="([^"]*)"/gi;
  const titleRe = /class="result__a"[^>]+href="[^"]*"[^>]*>([\s\S]*?)<\/a>/gi;
  let lm, tm;
  while ((lm = linkRe.exec(html)) !== null && links.length < n) {
    let href = lm[1];
    if (href.indexOf("uddg=") !== -1) {
      try {
        const u = new URL(href.startsWith("//") ? "https:" + href : href);
        const decoded = decodeURIComponent(u.searchParams.get("uddg") || "");
        if (decoded) href = decoded;
      } catch (_) { swallow("worker.search", _); }
    }
    if (href && href.startsWith("http")) links.push(href);
  }
  const titles = [];
  while ((tm = titleRe.exec(html)) !== null && titles.length < n) {
    titles.push(tm[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;/g, "'").trim());
  }
  const snippets = [];
  const snipRe = /class="result__snippet"[^>]*>([\s\S]*?)<\/a>/gi;
  let sm;
  while ((sm = snipRe.exec(html)) !== null) {
    snippets.push(sm[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&#x27;/g, "'").trim());
  }
  const results = links.map(function (href, i) {
    return { title: titles[i] || href, url: href, snippet: snippets[i] || "" };
  });
  if (results.length) return { ok: true, source: "ddg", query: q, results: results };
  // DDG 没结果（常见于 504 或限速）→ 走 Bing RSS 免费兜底
  const bing = await searchViaBingRss(q, n);
  if (bing.length) return { ok: true, source: "bing", query: q, results: bing };
  // 全后端不可达时如实报错 —— 旧版把"搜索挂了"伪装成"成功但空结果",
  // handleSearchProxy 的 502 分支与调用方的失败文案永远不可达
  if (ddgErr) return { ok: false, error: "搜索后端不可达: " + ddgErr, query: q, results: [] };
  return { ok: true, source: "ddg", query: q, results: [] };
}

// 搜索结果 → 模型可读文本（标题/摘要/URL）。带 URL 才能让它"附来源"，否则只能空口复述。
export function formatSearchForModel(q: string, r: SearchResult | null): string {
  if (!r || r.ok === false) return "搜索失败：" + ((r && r.error) || "未知错误");
  const list = (r.results || []).slice(0, 6);
  if (!list.length) return "（没有找到与「" + q + "」相关的结果）";
  const src = r.source === "deepseek" ? "DeepSeek" : (r.source === "exa" ? "Exa" : (r.source === "bing" ? "Bing" : "DuckDuckGo"));
  return "搜索「" + q + "」的结果（来源：" + src + "）：\n"
    + list.map(function (it, i) { return (i + 1) + ". " + it.title + "\n   " + (it.snippet || "") + "\n   " + it.url; }).join("\n");
}

export async function handleSearchProxy(request: Request, env: Env): Promise<Response> {
  if (request.method === "OPTIONS") {
    return new Response(null, {
      status: 204,
      headers: {
        "Access-Control-Allow-Origin": "*",
        "Access-Control-Allow-Methods": "GET,OPTIONS",
        "Access-Control-Allow-Headers": "*",
        "Access-Control-Max-Age": "86400",
      },
    });
  }
  const reqUrl = new URL(request.url);
  const q = (reqUrl.searchParams.get("q") || "").trim();
  const n = Math.min(10, Math.max(1, parseInt(reqUrl.searchParams.get("n") || "5", 10)));
  if (!q) return resp(JSON.stringify({ ok: false, error: "Missing ?q=" }), "application/json; charset=utf-8", 400);
  const engine = (reqUrl.searchParams.get("engine") || reqUrl.searchParams.get("src") || "").trim().toLowerCase();
  const deep = engine === "exa" || reqUrl.searchParams.get("deep") === "1";
  const out = await runSearch(env, q, { n: n, deep: deep });
  const status = (out && out.ok === false) ? 502 : 200;
  return resp(JSON.stringify(out), "application/json; charset=utf-8", status, { "Access-Control-Allow-Origin": "*" });
}
