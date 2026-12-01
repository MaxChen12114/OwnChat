// src/worker/sync.ts — 云同步五条独立通道：main / cost / exclude / chat / chars。
// 每条通道一个 KV key，各自做防御性合并，避免 main blob 整段 LWW 跨设备互相覆盖。
import { resp } from "./http.ts";
import { checkAuth } from "./auth.ts";
import { mergeChatBlobsServer, mergeCharsBlobsServer } from "./sync-merge.ts";
import { swallow } from "../swallow.ts";

// 云同步：单 key 存全部用户数据 blob
// GET /sync  → 返回 KV 里的 JSON blob（空时返回 "null"）
// PUT /sync  → 把 body 整段写入 KV（body 是前端 dump 出的 JSON 字符串）

export async function handleSync(request: Request, env: Env): Promise<Response> {
  if (checkAuth(request, env) !== true) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  if (!env.TAVERN_SYNC) {
    return resp("KV namespace 'TAVERN_SYNC' not bound. Add binding in wrangler.toml.", "text/plain; charset=utf-8", 500);
  }
  const KEY = "user:default";
  if (request.method === "GET") {
    const raw = await env.TAVERN_SYNC.get(KEY);
    return resp(raw || "null", "application/json; charset=utf-8");
  }
  if (request.method === "PUT") {
    const body = await request.text();
    if (!body) {
      return resp("Empty body", "text/plain; charset=utf-8", 400);
    }
    if (body.length > 5 * 1024 * 1024) {
      return resp("Body too large (>5MB)", "text/plain; charset=utf-8", 413);
    }
    await env.TAVERN_SYNC.put(KEY, body);
    return resp(
      JSON.stringify({ ok: true, savedAt: Date.now(), size: body.length }),
      "application/json; charset=utf-8"
    );
  }
  // 4.21 P2 删云端: DELETE /sync → 删除 main blob KV key (全局清空云端的一半)
  if (request.method === "DELETE") {
    await env.TAVERN_SYNC.delete(KEY);
    return resp(
      JSON.stringify({ ok: true, deleted: true, savedAt: Date.now() }),
      "application/json; charset=utf-8"
    );
  }
  return resp("Method not allowed", "text/plain; charset=utf-8", 405);
}

// 4.20: 费用独立同步 (/sync/cost) - 防止 main blob last-write-wins 跨设备覆盖 cost
// 4.50 起: 服务端做 per-day × per-device 分桶 max merge,即使两台设备并发 PUT 也不会丢数据,响应返回 merged 全量供客户端二次落地
export async function handleSyncCost(request: Request, env: Env): Promise<Response> {
  if (checkAuth(request, env) !== true) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  if (!env.TAVERN_SYNC) {
    return resp("KV namespace 'TAVERN_SYNC' not bound.", "text/plain; charset=utf-8", 500);
  }
  const KEY = "user:default:cost";
  if (request.method === "GET") {
    const raw = await env.TAVERN_SYNC.get(KEY);
    return resp(raw || "null", "application/json; charset=utf-8");
  }
  if (request.method === "PUT") {
    const body = await request.text();
    if (!body) return resp("Empty body", "text/plain; charset=utf-8", 400);
    if (body.length > 512 * 1024) return resp("Body too large (>512KB)", "text/plain; charset=utf-8", 413);
    let incoming;
    try { incoming = JSON.parse(body); } catch { return resp("Bad JSON", "text/plain; charset=utf-8", 400); }
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      return resp("Body must be object", "text/plain; charset=utf-8", 400);
    }
    const existing = await env.TAVERN_SYNC.get(KEY);
    let prev = {};
    if (existing) {
      try {
        prev = JSON.parse(existing);
        if (!prev || typeof prev !== "object" || Array.isArray(prev)) prev = {};
      } catch { prev = {}; }
    }
    // 4.50: 客户端改按设备分桶 { day: { deviceId: {cost,...} } };按 day×device 取 max,跨设备并集
    // 归一:旧扁平 {cost,...} → {legacy:{...}},兼容老客户端/历史数据
    const normDay = (e) => {
      if (!e || typeof e !== "object" || Array.isArray(e)) return {};
      if (typeof e.cost === "number" || typeof e.requests === "number" ||
          typeof e.prompt === "number" || typeof e.completion === "number") return { legacy: e };
      return e;
    };
    // 新桶带 models/estimated（按模型分线统计）；同设备跨端仍取 max，模型名并集。
    const mergeModels = (a, b) => {
      const out = {};
      const names = new Set([...Object.keys(a && typeof a === "object" ? a : {}), ...Object.keys(b && typeof b === "object" ? b : {})]);
      for (const name of names) {
        const x = (a && a[name]) || {};
        const y = (b && b[name]) || {};
        out[name] = {
          cost: Math.max(x.cost || 0, y.cost || 0),
          prompt: Math.max(x.prompt || 0, y.prompt || 0),
          completion: Math.max(x.completion || 0, y.completion || 0),
          requests: Math.max(x.requests || 0, y.requests || 0),
          estimated: Math.max(x.estimated || 0, y.estimated || 0),
        };
      }
      return out;
    };
    const merged = {};
    const days = new Set([...Object.keys(prev), ...Object.keys(incoming)]);
    for (const day of days) {
      const da = normDay(prev[day]);
      const db = normDay(incoming[day]);
      const devs = new Set([...Object.keys(da), ...Object.keys(db)]);
      const m = {};
      for (const dev of devs) {
        const a = da[dev] || {};
        const b = db[dev] || {};
        m[dev] = {
          cost: Math.max(a.cost || 0, b.cost || 0),
          prompt: Math.max(a.prompt || 0, b.prompt || 0),
          completion: Math.max(a.completion || 0, b.completion || 0),
          requests: Math.max(a.requests || 0, b.requests || 0),
          estimated: Math.max(a.estimated || 0, b.estimated || 0),
          models: mergeModels(a.models, b.models),
        };
      }
      merged[day] = m;
    }
    const mergedJson = JSON.stringify(merged);
    await env.TAVERN_SYNC.put(KEY, mergedJson);
    return resp(
      JSON.stringify({ ok: true, savedAt: Date.now(), days: Object.keys(merged).length, size: mergedJson.length, merged }),
      "application/json; charset=utf-8"
    );
  }
  // 4.21 P2 删云端: DELETE /sync/cost → 删除 cost KV key (全局清空云端的另一半)
  if (request.method === "DELETE") {
    await env.TAVERN_SYNC.delete(KEY);
    return resp(
      JSON.stringify({ ok: true, deleted: true, savedAt: Date.now() }),
      "application/json; charset=utf-8"
    );
  }
  return resp("Method not allowed", "text/plain; charset=utf-8", 405);
}

// 4.21-F: 排除清单独立同步通道 (/sync/exclude) - 让「只清云端/恢复」跨设备生效
// registry = { entries: { "<kind>:<key>": {kind,key,state:"excluded"|"restored",ts} } }
// 服务端按条目 ts 做 LWW 合并(谁后操作谁生效),响应返回 merged 全量供客户端二次落地
export async function handleSyncExclude(request: Request, env: Env): Promise<Response> {
  if (checkAuth(request, env) !== true) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  if (!env.TAVERN_SYNC) {
    return resp("KV namespace 'TAVERN_SYNC' not bound.", "text/plain; charset=utf-8", 500);
  }
  const KEY = "user:default:exclude";
  if (request.method === "GET") {
    const raw = await env.TAVERN_SYNC.get(KEY);
    return resp(raw || "null", "application/json; charset=utf-8");
  }
  if (request.method === "PUT") {
    const body = await request.text();
    if (!body) return resp("Empty body", "text/plain; charset=utf-8", 400);
    if (body.length > 256 * 1024) return resp("Body too large (>256KB)", "text/plain; charset=utf-8", 413);
    let incoming;
    try { incoming = JSON.parse(body); } catch { return resp("Bad JSON", "text/plain; charset=utf-8", 400); }
    const inEntries = (incoming && typeof incoming === "object" && incoming.entries && typeof incoming.entries === "object") ? incoming.entries : {};
    const existing = await env.TAVERN_SYNC.get(KEY);
    let prevEntries = {};
    if (existing) {
      try { const p = JSON.parse(existing); if (p && p.entries && typeof p.entries === "object") prevEntries = p.entries; } catch (e) { swallow("worker.sync", e); }
    }
    const merged = {};
    const ids = new Set([...Object.keys(prevEntries), ...Object.keys(inEntries)]);
    for (const id of ids) {
      const a = prevEntries[id], b = inEntries[id];
      const aok = a && typeof a.ts === "number";
      const bok = b && typeof b.ts === "number";
      if (aok && bok) merged[id] = b.ts >= a.ts ? b : a;
      else merged[id] = aok ? a : b;
    }
    const out = { entries: merged };
    const outJson = JSON.stringify(out);
    await env.TAVERN_SYNC.put(KEY, outJson);
    return resp(
      JSON.stringify({ ok: true, savedAt: Date.now(), count: Object.keys(merged).length, merged: out }),
      "application/json; charset=utf-8"
    );
  }
  if (request.method === "DELETE") {
    await env.TAVERN_SYNC.delete(KEY);
    return resp(JSON.stringify({ ok: true, deleted: true, savedAt: Date.now() }), "application/json; charset=utf-8");
  }
  return resp("Method not allowed", "text/plain; charset=utf-8", 405);
}

// 4.76: 聊天会话独立同步通道 (/sync/chat) —— 把 cfw_chat_session_v1 移出 main blob,改 slot 级合并
// 避免 main blob 整段 LWW 跨设备互相覆盖聊天(同 4.20 cost 把费用拆出 main 的思路)。blob 结构:
//   { slots:{ [slotKey]:{ updatedAt, deviceId, hash } }, msgs:{ [slotKey]: messages[] },
//     tombstones:{ [slotKey]:{ deletedAt, deviceId } }, convMeta:{ [base]:{ [convId]:{name,createdAt} } } }
// 服务端只做「防御性」合并(slot 按 updatedAt max、tombstone 按 deletedAt max、二者按时间裁决生死),
// 返回 merged 全量供客户端二次落地;真正的「两端都改」冲突检测在客户端用 syncedHash 做。
export async function handleSyncChat(request: Request, env: Env): Promise<Response> {
  if (checkAuth(request, env) !== true) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  if (!env.TAVERN_SYNC) {
    return resp("KV namespace 'TAVERN_SYNC' not bound.", "text/plain; charset=utf-8", 500);
  }
  const KEY = "user:default:chat";
  if (request.method === "GET") {
    const raw = await env.TAVERN_SYNC.get(KEY);
    return resp(raw || "null", "application/json; charset=utf-8");
  }
  if (request.method === "PUT") {
    const body = await request.text();
    if (!body) return resp("Empty body", "text/plain; charset=utf-8", 400);
    if (body.length > 5 * 1024 * 1024) return resp("Body too large (>5MB)", "text/plain; charset=utf-8", 413);
    let incoming;
    try { incoming = JSON.parse(body); } catch { return resp("Bad JSON", "text/plain; charset=utf-8", 400); }
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      return resp("Body must be object", "text/plain; charset=utf-8", 400);
    }
    const existing = await env.TAVERN_SYNC.get(KEY);
    let prev = {};
    if (existing) { try { const p = JSON.parse(existing); if (p && typeof p === "object" && !Array.isArray(p)) prev = p; } catch (e) { swallow("worker.sync", e); } }
    const merged = mergeChatBlobsServer(prev, incoming);
    const mergedJson = JSON.stringify(merged);
    await env.TAVERN_SYNC.put(KEY, mergedJson);
    return resp(
      JSON.stringify({ ok: true, savedAt: Date.now(), slots: Object.keys(merged.slots || {}).length, size: mergedJson.length, merged }),
      "application/json; charset=utf-8"
    );
  }
  if (request.method === "DELETE") {
    await env.TAVERN_SYNC.delete(KEY);
    // 清空聊天快照时，把实时事件也一并清掉，避免旧事件把已删会话“复活”。
    if (env.TAVERN_EVENTS) {
      try { await env.TAVERN_EVENTS.prepare("DELETE FROM chat_events WHERE user = ?").bind("default").run(); } catch (e) { swallow("worker.sync", e); }
    }
    return resp(JSON.stringify({ ok: true, deleted: true, savedAt: Date.now() }), "application/json; charset=utf-8");
  }
  return resp("Method not allowed", "text/plain; charset=utf-8", 405);
}

// 4.78: 角色卡独立同步通道 (/sync/chars) —— 把 tavern_chars_v2(角色卡 + 好感度)移出 main blob,
// 改按卡 id LWW 合并 + tombstone,避免 main blob 整段 LWW 跨设备互相覆盖角色卡(同 4.20 cost / 4.76 chat 思路)。blob 结构:
//   { cards:{ [id]:cardObj }, meta:{ [id]:{updatedAt,deviceId,hash} },
//     affections:{ [cardId]:{value,updatedAt} }, tombstones:{ [id]:{deletedAt,deviceId} } }
// 服务端按 meta.updatedAt / affections.updatedAt / tombstones.deletedAt 取较新者合并,并用时间戳裁决卡与同名 tombstone 的生死。
export async function handleSyncChars(request: Request, env: Env): Promise<Response> {
  if (checkAuth(request, env) !== true) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  if (!env.TAVERN_SYNC) {
    return resp("KV namespace 'TAVERN_SYNC' not bound.", "text/plain; charset=utf-8", 500);
  }
  const KEY = "user:default:chars";
  if (request.method === "GET") {
    const raw = await env.TAVERN_SYNC.get(KEY);
    return resp(raw || "null", "application/json; charset=utf-8");
  }
  if (request.method === "PUT") {
    const body = await request.text();
    if (!body) return resp("Empty body", "text/plain; charset=utf-8", 400);
    if (body.length > 5 * 1024 * 1024) return resp("Body too large (>5MB)", "text/plain; charset=utf-8", 413);
    let incoming;
    try { incoming = JSON.parse(body); } catch { return resp("Bad JSON", "text/plain; charset=utf-8", 400); }
    if (!incoming || typeof incoming !== "object" || Array.isArray(incoming)) {
      return resp("Body must be object", "text/plain; charset=utf-8", 400);
    }
    const existing = await env.TAVERN_SYNC.get(KEY);
    let prev = {};
    if (existing) { try { const p = JSON.parse(existing); if (p && typeof p === "object" && !Array.isArray(p)) prev = p; } catch (e) { swallow("worker.sync", e); } }
    const merged = mergeCharsBlobsServer(prev, incoming);
    const mergedJson = JSON.stringify(merged);
    await env.TAVERN_SYNC.put(KEY, mergedJson);
    return resp(
      JSON.stringify({ ok: true, savedAt: Date.now(), cards: Object.keys(merged.cards || {}).length, size: mergedJson.length, merged }),
      "application/json; charset=utf-8"
    );
  }
  if (request.method === "DELETE") {
    await env.TAVERN_SYNC.delete(KEY);
    return resp(JSON.stringify({ ok: true, deleted: true, savedAt: Date.now() }), "application/json; charset=utf-8");
  }
  return resp("Method not allowed", "text/plain; charset=utf-8", 405);
}
