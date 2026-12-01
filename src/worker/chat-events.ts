// src/worker/chat-events.ts — 实时聊天事件通道（D1 自增 seq + 短轮询）。
import { resp } from "./http.ts";
import { checkAuth } from "./auth.ts";

interface ChatEventInput {
  convId: string;
  eventId: string;
  type: string;
  deviceId: string;
  payloadText: string;
}

// ─── 实时聊天事件（D1） ───────────────────────────────────────
// 事件表只做追加；seq 由 D1 自增，是跨设备唯一顺序。客户端按 since 轮询。
const CHAT_EVENT_TYPES = new Set([
  "msg.append",
  "conv.create",
  "conv.meta",
  "conv.delete",
  "session.replace",
  "conv.invalidate",
]);
const CHAT_EVENT_CONV_RE = /^c_[A-Za-z0-9_-]{1,80}$/;
const CHAT_EVENT_ID_RE = /^e_[A-Za-z0-9_-]{1,96}$/;
const CHAT_EVENT_MAX_BYTES = 256 * 1024;
const CHAT_EVENT_BATCH = 50;
const CHAT_EVENT_KEEP = 2000;

function chatEventJson(value) {
  return JSON.stringify(value);
}

function parseChatEventPayload(text: unknown) {
  // String() 与 JSON.parse 自己的隐式转换等价（string 入参逐字一致）。
  try { return JSON.parse(String(text)); } catch { return null; }
}

export async function handleChatEvents(request: Request, env: Env, ctx: ExecutionContext): Promise<Response> {
  if (checkAuth(request, env) !== true) {
    return resp("Unauthorized", "text/plain; charset=utf-8", 401);
  }
  if (!env.TAVERN_EVENTS) {
    return resp(JSON.stringify({ error: "实时同步未启用：D1 binding TAVERN_EVENTS 未绑定", code: "d1_not_bound" }), "application/json; charset=utf-8", 503);
  }
  const db = env.TAVERN_EVENTS;
  const user = "default";

  if (request.method === "GET") {
    const url = new URL(request.url);
    const hasSince = url.searchParams.has("since");
    const sinceRaw = Number(url.searchParams.get("since"));
    const since = Number.isFinite(sinceRaw) && sinceRaw >= 0 ? Math.floor(sinceRaw) : -1;
    const latestRow = await db.prepare("SELECT COALESCE(MAX(seq), 0) AS latest FROM chat_events WHERE user = ?").bind(user).first();
    const latestSeq = Number(latestRow && latestRow.latest) || 0;
    // 没有 since / since<0：只报最新 seq，供客户端 bootstrap。
    if (!hasSince || since < 0) {
      return resp(JSON.stringify({ ok: true, events: [], latestSeq, reset: false, bootstrap: true }), "application/json; charset=utf-8");
    }
    // 落后太多：让客户端走 /sync/chat 全量快照，再重置基线。
    if (since < latestSeq - CHAT_EVENT_KEEP) {
      return resp(JSON.stringify({ ok: true, events: [], latestSeq, reset: true }), "application/json; charset=utf-8");
    }
    // 客户端基线比服务端还新 —— 说明事件表被清过（「覆盖云端」）或换了账号。
    // 不回 reset 的话，这些设备会拿着一个永远追不上的 since 干等，表现像"同步坏了"。
    if (since > latestSeq) {
      return resp(JSON.stringify({ ok: true, events: [], latestSeq, reset: true }), "application/json; charset=utf-8");
    }
    const r = await db.prepare(
      "SELECT seq, conv_id, event_id, device_id, type, payload, created_at FROM chat_events WHERE user = ? AND seq > ? ORDER BY seq ASC LIMIT 500"
    ).bind(user, since).all();
    const rows: Array<Record<string, unknown>> = (r && r.results) || [];
    const events = rows.map((row) => ({
      seq: Number(row.seq),
      eventId: row.event_id,
      convId: row.conv_id,
      deviceId: row.device_id,
      type: row.type,
      payload: parseChatEventPayload(row.payload),
      createdAt: Number(row.created_at),
    }));
    return resp(JSON.stringify({ ok: true, events, latestSeq, reset: false }), "application/json; charset=utf-8");
  }

  if (request.method === "POST") {
    const body = await request.text();
    if (!body) return resp("Empty body", "text/plain; charset=utf-8", 400);
    if (body.length > 1.5 * 1024 * 1024) return resp("Body too large (>1.5MB)", "text/plain; charset=utf-8", 413);
    let incoming;
    try { incoming = JSON.parse(body); } catch { return resp("Bad JSON", "text/plain; charset=utf-8", 400); }
    const list = Array.isArray(incoming && incoming.events)
      ? incoming.events
      : (incoming && incoming.event ? [incoming.event] : []);
    if (!list.length) return resp("No events", "text/plain; charset=utf-8", 400);
    if (list.length > CHAT_EVENT_BATCH) return resp("Too many events", "text/plain; charset=utf-8", 400);

    const now = Date.now();
    const validated: ChatEventInput[] = [];
    for (const ev of list) {
      if (!ev || typeof ev !== "object") return resp("Bad event", "text/plain; charset=utf-8", 400);
      const convId = String(ev.convId || "");
      const eventId = String(ev.eventId || "");
      const type = String(ev.type || "");
      const deviceId = String(ev.deviceId || "").slice(0, 80);
      if (!CHAT_EVENT_CONV_RE.test(convId)) return resp("Bad convId", "text/plain; charset=utf-8", 400);
      if (!CHAT_EVENT_ID_RE.test(eventId)) return resp("Bad eventId", "text/plain; charset=utf-8", 400);
      if (!CHAT_EVENT_TYPES.has(type)) return resp("Bad event type", "text/plain; charset=utf-8", 400);
      const payload = (ev.payload && typeof ev.payload === "object" && !Array.isArray(ev.payload)) ? ev.payload : {};
      if (type === "msg.append") {
        const msg = payload.message;
        if (!msg || typeof msg !== "object" || !/^m_[A-Za-z0-9_-]{1,96}$/.test(String(msg.id || ""))) {
          return resp("msg.append requires message.id", "text/plain; charset=utf-8", 400);
        }
      }
      const payloadText = chatEventJson(payload);
      if (payloadText.length > CHAT_EVENT_MAX_BYTES) {
        return resp(JSON.stringify({ error: "event too large", code: "event_too_large", eventId }), "application/json; charset=utf-8", 413);
      }
      validated.push({ convId, eventId, type, deviceId, payloadText });
    }

    const stmts = validated.map((v) =>
      db.prepare(
        "INSERT OR IGNORE INTO chat_events (user, conv_id, event_id, device_id, type, payload, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)"
      ).bind(user, v.convId, v.eventId, v.deviceId, v.type, v.payloadText, now)
    );
    if (typeof db.batch === "function") await db.batch(stmts);
    else for (const stmt of stmts) await stmt.run();

    const marks = validated.map(() => "?").join(",");
    const sel = await db.prepare(
      `SELECT event_id, seq FROM chat_events WHERE user = ? AND event_id IN (${marks})`
    ).bind(user, ...validated.map((v) => v.eventId)).all();
    const seqMap: Record<string, number> = {};
    for (const row of ((sel && sel.results) || [])) seqMap[String(row.event_id)] = Number(row.seq);
    const latestRow = await db.prepare("SELECT COALESCE(MAX(seq), 0) AS latest FROM chat_events WHERE user = ?").bind(user).first();
    const latestSeq = Number(latestRow && latestRow.latest) || 0;
    if (ctx && typeof ctx.waitUntil === "function" && latestSeq > CHAT_EVENT_KEEP) {
      ctx.waitUntil(
        db.prepare("DELETE FROM chat_events WHERE user = ? AND seq <= ?").bind(user, latestSeq - CHAT_EVENT_KEEP).run().catch(() => {})
      );
    }
    return resp(JSON.stringify({
      ok: true,
      events: validated.map((v) => ({ eventId: v.eventId, seq: seqMap[v.eventId] || 0 })),
      latestSeq,
    }), "application/json; charset=utf-8");
  }

  if (request.method === "DELETE") {
    await db.prepare("DELETE FROM chat_events WHERE user = ?").bind(user).run();
    return resp(JSON.stringify({ ok: true, deleted: true, savedAt: Date.now() }), "application/json; charset=utf-8");
  }
  return resp("Method not allowed", "text/plain; charset=utf-8", 405);
}
