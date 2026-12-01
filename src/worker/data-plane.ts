// src/worker/data-plane.ts — 数据面三端点的鉴权、体积闸与响应包装；SQL 实现在 src/data-api.ts。
import { resp } from "./http.ts";
import { checkAuth } from "./auth.ts";
import { dataExec, dataTx, dataSearch } from "../data-api.ts";
import type { DataApiResult } from "../data-api.ts";

// ── 数据面三端点。实现全部在 src/data-api.js；这里只做鉴权、体积闸与响应包装。
// 与 Node sidecar 同一条代码路径（sidecar 把请求转给 worker.fetch），不存在第二份 SQL 拼接。
export async function handleDataPlane(request: Request, env: Env, url: URL): Promise<Response> {
  if (checkAuth(request, env) !== true) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  if (!env.TAVERN_EVENTS) {
    return resp(JSON.stringify({ error: "统一存储未启用：D1 binding TAVERN_EVENTS 未绑定", code: "d1_not_bound" }), "application/json; charset=utf-8", 503);
  }
  const db = env.TAVERN_EVENTS;
  let result: DataApiResult;
  try {
    if (url.pathname === "/api/data/search") {
      if (request.method !== "GET") return resp("Method not allowed", "text/plain; charset=utf-8", 405);
      result = await dataSearch(db, url.searchParams);
    } else {
      if (request.method !== "POST") return resp("Method not allowed", "text/plain; charset=utf-8", 405);
      // 角色卡的 assets 预算允许 4M 字符（常是 base64 data URI），旧 IDB 没有请求体上限。
      // 统一存储把整卡塞进一条 INSERT 后，1MiB/4MiB 的老上限会把合法卡片打成 413；两档统一抬到 12MiB
      // （D1/Worker 自身请求体上限远高于此，侧车 MAX_REQUEST_BYTES=32MiB）。
      const maxBytes = 12 * 1024 * 1024;
      const text = await request.text();
      if (text.length > maxBytes) {
        return resp(JSON.stringify({ error: "body too large" }), "application/json; charset=utf-8", 413);
      }
      let body = null;
      try { body = JSON.parse(text); } catch (e) {
        return resp(JSON.stringify({ error: "bad json" }), "application/json; charset=utf-8", 400);
      }
      result = url.pathname === "/api/data/tx" ? await dataTx(db, body) : await dataExec(db, body);
    }
  } catch (e) {
    return resp(JSON.stringify({ error: "数据面不可用", code: "data_error", detail: String((e && e.message) || e) }), "application/json; charset=utf-8", 500);
  }
  return resp(JSON.stringify(result.json), "application/json; charset=utf-8", result.status);
}
