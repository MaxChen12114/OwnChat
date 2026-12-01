/**
 * The six reach tools, moved out of the classic wiring verbatim.
 *
 * Every schema, description and error string is the model-visible contract; `test/agent-reach.test.mjs`
 * snapshots all of them, so this file is a move, not a rewrite. The bodies only orchestrate: the
 * parsers come from `createReach` (through {@link ReachToolContext.svc}), the transports from
 * {@link ReachToolContext.transport}, and the three page facts (`proxy`, `isDesktop`, `origin`) are
 * captured once at mount, exactly like the old `PROXY` / `IS_DESKTOP` constants.
 *
 * `AGENT_REACH_SKILL` is kept as a constant but nothing injects it into a prompt: every tool
 * description already carries its own usage guidance, so the text is dead weight until someone
 * wires it into the system prompt.
 *
 * @module services/agent/reach/tools
 */
import type { ToolRegistry } from "../agent-kernel";
import type { ReachApi } from "../reach";
import type { ReachTransport } from "./transport";

/** The per-instance inputs; `svc` is the pure half, `transport` the IO half. */
export interface ReachToolContext {
  readonly svc: ReachApi;
  readonly transport: ReachTransport;
  /** Worker proxy path, captured once by `initReach`. */
  readonly proxy: string;
  /** True inside the desktop shell, captured once by `initReach`. */
  readonly isDesktop: boolean;
  /** `location.origin` at call time; `""` outside a page. */
  origin(): string;
}

// SKILL.md text (kept for reference; nothing injects it — see the file header).
export const AGENT_REACH_SKILL = `
# Agent-Reach Skill

## 能力
- **fetch_page(url)**          读任意网页内容（**本站自身地址/相对路径=同源直读**——读自己的源码就用这个；桌面端 Rust 原生直连优先，其余走 /api/fetch worker 代理，绕墙 / CORS）
- **web_search(query, deep?)** 全网搜索：默认免费 DDG；deep=true 升级 Exa 语义搜索(付费 ~$0.007/次)，返回标题 + 摘要 + 链接
- **search_bilibili(keyword)** B 站搜索视频/专栏，无需登录
- **search_github(query)**     搜 GitHub 仓库（star 排序）
- **read_rss(url)**            解析 RSS/Atom 订阅源
- **reach_diagnose()**         联网自检：逐步报告联网在哪一环失败（环境/同源代理/原生直连/跨域直连）
- **reach_cost()**             查询本会话联网工具已消耗（web_search 命中 Exa 的次数与估算花费）

## 使用原则
1. 需要读具体页面内容 → fetch_page
2. 需要找信息但不知道 URL → web_search
3. 国内内容（B 站）→ search_bilibili
4. 找开源项目 → search_github
5. 订阅博客/新闻 → read_rss

## 成本意识（重要）
- **fetch_page / search_bilibili / search_github / read_rss = 免费**（走代理或原生，不计费）。
- **web_search = 默认免费**：默认走 DDG 不花钱；只有显式 deep=true 才走 Exa（约 $0.007/次≈0.05 元）。按需升级，别默认深搜。
- 原则：**已知或能猜到 URL 时优先 fetch_page（免费）**，只有“不知道去哪找”时才用 web_search；勿对同一问题反复搜。
- 你每轮推理本身也按 token 计费，无谓的超长输出 / 反复调用都在烧钱，按需精简。
- 想知道花了多少，调 reach_cost。

## 被墙说明
- 所有工具均通过原生直连 / 内部代理中转，agent 无需感知网络环境
- Bilibili / GitHub 国内直连优先；网页端均走 /api/fetch worker 代理
- 所有外呼均带超时，不会因某个网站无响应而挂死任务
`.trim();

/**
 * Build the registration function over one context.
 *
 * @returns `defineTools`, the same callable the old wiring exposed as `AgentReach.defineTools`.
 */
export function createReachTools(ctx: ReachToolContext): { defineTools(registry: ToolRegistry): ToolRegistry } {
  const svc = ctx.svc;
  const transport = ctx.transport;
  const PROXY = ctx.proxy;

  /** The one `{ ok:false, error }` refusal shape; every body answers through it. */
  function refuse(error: string): { ok: false; error: string } {
    return { ok: false, error: error };
  }

  /** fetch_page's failures carry the requested URL too — the model needs it to retry elsewhere. */
  function refusePage(url: string, error: string): { ok: false; url: string; error: string } {
    return { ok: false, url: url, error: error };
  }

  function defineTools(registry: ToolRegistry): ToolRegistry {
    if (!registry || typeof registry.define !== "function") {
      throw new Error("[agent-reach] 需要传入有效的 ToolRegistry（来自 agent-kernel.js）");
    }

    // ── fetch_page ──────────────────────────────────────────────────────────────
    registry.define({
      name: "fetch_page",
      description:
        "读取任意网页的文本内容。本站自己的地址（含 \"/\" 开头的相对路径，如 /js/text/engine/app.js）走**同源直读**（页面直接读，不经代理，读自己部署的前端源码就用这个）；" +
        "其余地址桌面端优先 Rust 原生直连，网页端/失败时走 /api/fetch worker 代理（绕过 GFW 和 CORS）。" +
        "适合：读文章、文档、GitHub README、B 站专栏、本站自己的源码文件等。均带超时，不会挂死。",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "要读取的网页 URL" },
          max_chars: { type: "integer", description: "本次最多返回字符数，默认 8000" },
          offset: {
            type: "integer",
            description: "从第几个字符开始返回（默认 0）。大页面/大源码分次读：结果里的 nextOffset 直接传回来即可续读",
          },
        },
        required: ["url"],
        additionalProperties: false,
      },
      async run(args: Record<string, unknown>) {
        const url = args && typeof args.url === "string" ? args.url.trim() : "";
        if (!url) return refuse("url 不能为空");
        const maxChars = Math.max(500, Math.min(40000, Number(args.max_chars) || 8000));
        // Large pages and large sources need to be read past the head: max_chars alone left the
        // middle unreachable. offset is a character offset, and the slice always happens after the
        // full text is in hand, so all three paths share one meaning of the two numbers.
        const offset = Math.max(0, Math.min(5 * 1024 * 1024, Number(args.offset) || 0));
        const page = (t: unknown) => svc.pageSlice(t, maxChars, offset);
        // Same-origin first: read it in the page, with no proxy and no network hop. Routing our own
        // site through the worker's /api/fetch makes the Worker call itself as a subrequest, which
        // Cloudflare cuts off; an external relay was tried and Cloudflare recognised the Worker
        // egress just the same. A relative path ("/js/...") is the supported way to read our own
        // deployed source; an absolute URL for this host is rewritten to one.
        const _origin = ctx.origin();
        const _isSameOrigin = url.charAt(0) === "/" || (!!_origin && (url === _origin || url.indexOf(_origin + "/") === 0));
        if (_isSameOrigin) {
          const _rel = url.charAt(0) === "/" ? url : url.slice(_origin.length) || "/";
          try {
            const _sr = await transport.fetchWithTimeout(_rel, {}, transport.defaultTimeoutMs);
            if (!_sr.ok) return refusePage(url, "同源读取失败：HTTP " + _sr.status + "（" + _rel + "）");
            const _sraw = await _sr.text();
            const _sct = (_sr.headers && _sr.headers.get && _sr.headers.get("content-type")) || "";
            const _stxt = /text\/html/i.test(_sct) || /^\s*</.test(_sraw) ? svc.htmlToText(_sraw) : _sraw;
            if (!_stxt || !_stxt.trim()) return refusePage(url, "同源读取为空：" + _rel);
            // Same-origin reads skip the 150-character floor the proxy path applies: short files
            // like JS and CSS must come back exactly as they are.
            return Object.assign({ ok: true, source: "same-origin", url: _rel }, page(_stxt));
          } catch (e) {
            return refusePage(url, "同源读取异常：" + errText(e));
          }
        }
        // Desktop: native Rust request (no CORS, no egress blocking). It has to ask for
        // offset + maxChars bytes because the body is sliced after the fact, not streamed.
        const nativeFirst = await transport.tryNativeFetch(url, maxChars + offset);
        if (nativeFirst != null && nativeFirst.trim()) {
          return Object.assign({ ok: true, source: "native", url: url }, page(nativeFirst));
        }
        // Web: the /api/fetch worker proxy (same-origin Cloudflare egress, same path web_search
        // uses).
        try {
          const _pr = await transport.fetchWithTimeout(PROXY + "?url=" + encodeURIComponent(url), {}, transport.defaultTimeoutMs);
          if (_pr.ok) {
            const _raw = await _pr.text();
            const _ct = (_pr.headers && _pr.headers.get && _pr.headers.get("content-type")) || "";
            // A missing proxy route answers with the SPA shell — a bare script tag, which
            // htmlToText turns into almost nothing. Skip the Jina fallback in that case.
            const _txt = /text\/html/i.test(_ct) || /^\s*</.test(_raw) ? svc.htmlToText(_raw) : _raw;
            if (_txt && _txt.trim().length > 150) {
              return Object.assign({ ok: true, source: "proxy", url: url }, page(_txt));
            }
          }
        } catch (e) {
          /* fall through to the refusal below, exactly like the old empty catch */
        }
        return refusePage(url, "fetch_page 失败：原生直连不可用（非桌面端），/api/fetch 代理无有效内容");
      },
    });

    // ── web_search ──────────────────────────────────────────────────────────────
    registry.define({
      name: "web_search",
      description:
        "全网搜索，返回标题 + 摘要 + 链接列表。" +
        "默认走免费 DDG（够用、零成本）；仅当设 deep=true 时才升级到 Exa 语义搜索（付费约 $0.007/次≈0.05 元）。桌面端 DDG 无结果会自动降级原生直连。" +
        "成本提示：先用默认免费搜索，只有结果不够准/不够全时再带 deep=true；已知具体 URL 时优先用免费的 fetch_page，勿对同一问题反复搜。" +
        "适合：找最新资讯、学术资料、技术文档、产品信息等。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索关键词或问题" },
          count: { type: "integer", description: "返回结果数，默认 5，最多 10" },
          deep: {
            type: "boolean",
            description: "是否升级到 Exa 深度语义搜索（付费约 $0.007/次≈0.05 元）。默认 false 走免费 DDG；仅当普通搜索结果不够准/不够全时才设 true。",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async run(args: Record<string, unknown>) {
        const q = args && typeof args.query === "string" ? args.query.trim() : "";
        if (!q) return refuse("query 不能为空");
        const count = Math.max(1, Math.min(10, Number(args.count) || 5));
        const deep = args && args.deep === true;

        const found = await transport.multiSourceSearch(q, count, deep);
        if (found && found.results && found.results.length > 0) {
          // Only exa bills, and the description has to say so explicitly — otherwise the model
          // over-avoids the free sources.
          const cost = svc.costForSource(found.source);
          if (cost.billable) svc.bumpCost(cost.usd);
          return {
            ok: true,
            source: found.source,
            query: q,
            results: found.results,
            cost: cost,
            session_cost: svc.costSummary(),
          };
        }
        return {
          ok: false,
          error: "所有搜索源均无结果，请稍后重试或换一个关键词",
          cost: { usd: 0, note: "无结果未计费" },
        };
      },
    });

    // ── search_bilibili ─────────────────────────────────────────────────────────
    registry.define({
      name: "search_bilibili",
      description:
        "搜索 B 站视频、专栏、UP 主等内容。无需登录，国内直连。" + "适合：找教程视频、UP 主内容、B 站热门话题等。",
      parameters: {
        type: "object",
        properties: {
          keyword: { type: "string", description: "搜索关键词" },
          search_type: {
            type: "string",
            enum: ["video", "article", "bili_user"],
            description: "搜索类型：video=视频（默认），article=专栏，bili_user=UP 主",
          },
          count: { type: "integer", description: "返回数量，默认 5，最多 20" },
        },
        required: ["keyword"],
        additionalProperties: false,
      },
      async run(args: Record<string, unknown>) {
        const kw = args && typeof args.keyword === "string" ? args.keyword.trim() : "";
        if (!kw) return refuse("keyword 不能为空");
        const stype = args.search_type ? String(args.search_type) : "video";
        const count = Math.max(1, Math.min(20, Number(args.count) || 5));

        const url = svc.biliUrl(kw, stype, count);

        const _biliHeaders = {
          "User-Agent":
            "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36",
          "Referer": "https://www.bilibili.com",
          "Origin": "https://www.bilibili.com",
        };
        try {
          const r = await transport.safeFetch(url, { headers: _biliHeaders });
          if (!r.ok) throw new Error("B 站 API 返回 " + r.status);
          const json = await r.json();
          const results = svc.biliResults(json, count);
          return { ok: true, keyword: kw, search_type: stype, results };
        } catch (e) {
          return refuse("B 站搜索失败: " + errText(e));
        }
      },
    });

    // ── search_github ───────────────────────────────────────────────────────────
    registry.define({
      name: "search_github",
      description:
        "搜索 GitHub 仓库，按 star 数排序。适合：找开源项目、工具、框架等。" + "返回仓库名、描述、star 数、主要语言、URL。",
      parameters: {
        type: "object",
        properties: {
          query: { type: "string", description: "搜索词，支持 GitHub 高级语法如 language:python」" },
          count: { type: "integer", description: "返回数量，默认 5，最多 10" },
          sort: {
            type: "string",
            enum: ["stars", "updated", "forks"],
            description: "排序方式，默认 stars",
          },
        },
        required: ["query"],
        additionalProperties: false,
      },
      async run(args: Record<string, unknown>) {
        const q = args && typeof args.query === "string" ? args.query.trim() : "";
        if (!q) return refuse("query 不能为空");
        const count = Math.max(1, Math.min(10, Number(args.count) || 5));
        const sort = args.sort ? String(args.sort) : "stars";

        const url = svc.githubUrl(q, sort, count);

        try {
          const r = await transport.safeFetch(url, {
            headers: { "Accept": "application/vnd.github+json" },
          });
          if (!r.ok) throw new Error("GitHub API " + r.status);
          const data = await r.json();
          const results = svc.githubResults(data, count);
          return { ok: true, query: q, sort, results };
        } catch (e) {
          return refuse("GitHub 搜索失败: " + errText(e));
        }
      },
    });

    // ── read_rss ────────────────────────────────────────────────────────────────
    registry.define({
      name: "read_rss",
      description: "解析 RSS/Atom 订阅源，返回最新文章列表（标题、链接、摘要、发布时间）。",
      parameters: {
        type: "object",
        properties: {
          url: { type: "string", description: "RSS/Atom 订阅链接" },
          count: { type: "integer", description: "返回条数，默认 5，最多 20" },
        },
        required: ["url"],
        additionalProperties: false,
      },
      async run(args: Record<string, unknown>) {
        const url = args && typeof args.url === "string" ? args.url.trim() : "";
        if (!url) return refuse("url 不能为空");
        const count = Math.max(1, Math.min(20, Number(args.count) || 5));

        try {
          // Fetch the raw XML through native/proxy with a timeout; the outer catch owns failures.
          let xml = "";
          const r = await transport.safeFetch(url, {
            headers: { "Accept": "application/rss+xml, application/xml, text/xml" },
          });
          // Without the r.ok check a 404 or an anti-bot page parses as valid XML with zero
          // entries, and the model reports "the feed is empty" instead of "the request failed".
          if (!r.ok) return refuse("HTTP " + r.status + "（订阅源不可达或拒绝访问）");
          xml = await r.text();

          // Minimal XML parsing: no DOM, so it also works where DOM is absent. Implementation in
          // the service.
          const items = svc.parseRss(xml, count);

          return { ok: true, url, count: items.length, items };
        } catch (e) {
          return refuse("RSS 解析失败: " + errText(e));
        }
      },
    });

    // ── reach_cost ────────────────────────────────────────────────────────────────
    // Give the agent a sense of what reach costs: cumulative Exa spend from web_search, persisted
    // locally.
    registry.define({
      name: "reach_cost",
      description:
        "查询本设备累计的联网付费消耗：web_search 命中 Exa 的次数与估算花费（USD / 人民币）。" +
        "fetch_page、search_bilibili、search_github、read_rss 均免费、不计入。只读、无副作用、不花钱。" +
        "用户问『联网花了多少钱 / 还剩多少额度』时调用。注意：仅统计搜索 API 费用，不含模型对话 token 费。",
      parameters: { type: "object", properties: {}, additionalProperties: false },
      async run() {
        const s = svc.costSummary();
        return {
          ok: true,
          web_search_exa_calls: s.searches,
          spent_usd: s.usd,
          spent_rmb_est: s.rmb,
          note:
            "仅 web_search 经 Exa 的费用（每次≈$" +
            svc.exaCost() +
            "）；其余联网工具免费。模型对话 token 费不在此统计内。",
        };
      },
    });

    // ── reach_diagnose ──────────────────────────────────────────────────────────
    // The first thing to run when a user reports "reach never works": it reports step by step
    // which hop is failing.
    registry.define({
      name: "reach_diagnose",
      description:
        "联网自检工具：依次探测【运行环境 / 同源 API 路由部署 / web_search(Exa/DDG) 通道 / fetch_page 代理通道 / 桌面原生直连 / 浏览器跨域直连】" +
        "六个通道，多目标探针(任一成功即判网络可达，不被 B 站等单站反爬带偏)，逐步报告每一步是否成功及失败原因，" +
        "用于定位『联网访问失败 / 从未成功』的确切故障点。只读、无副作用。" +
        "当用户反馈联网工具用不了时，应优先调用本工具自检，再据结果说明问题。",
      parameters: {
        type: "object",
        properties: {
          test_url: { type: "string", description: "用于探测的目标 URL，默认多目标(百度 / example.com / B 站)" },
        },
        additionalProperties: false,
      },
      async run(args: Record<string, unknown>) {
        const url = args && typeof args.test_url === "string" ? args.test_url : "";
        try {
          const report = await svc.diagnose(url);
          return { ok: true, report: report };
        } catch (e) {
          return refuse(errText(e));
        }
      },
    });

    return registry;
  }

  return { defineTools: defineTools };
}

/** `String(e && e.message ? e.message : e)` — the one error spelling every body used. */
function errText(e: unknown): string {
  if (e && typeof e === "object") {
    const message = Reflect.get(e, "message");
    if (message) return String(message);
  }
  return String(e);
}
