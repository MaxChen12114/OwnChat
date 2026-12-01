// src/worker/streaming.ts — SSE 心跳包装（只在 Dev Panel 显式调试流时使用）。

// 524 修复：上游 SSE 流外包一层心跳，每 25s 向流里注入 `: ping` SSE 注释行。
// 注释行不以 data: 开头，浏览器和标准 SSE 解析器自动忽略，对前端零侵入。
// 防止思考模式长沉默期（V4-Pro 思考 chunk 间隔可超 100s）被 CF 边缘阈值切断。
// 注意:默认聊天流不再包装(直接透传 upstream.body),本函数仅在
// X-Debug-Stream: 1 + debugEcho 的调试路径使用。
import { swallow } from "../swallow.ts";

export function streamWithHeartbeat(upstreamBody: ReadableStream<Uint8Array>, prefixChunk: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const encoder = new TextEncoder();
      // dev 回显: 仅 dev/解锁本人调试时,流首注入一行 SSE 注释(": __dbg__ {...}")
      // 携带"真正发给模型"的 system 装配 + 最终 messages 快照。注释行不以 data: 开头,
      // 标准 SSE 解析器(含本站前端)自动忽略,对正常聊天零侵入。红线无关: 只读反射,不改任何 prompt。
      if (prefixChunk) { try { controller.enqueue(encoder.encode(prefixChunk)); } catch (e) { swallow("worker.streaming", e); } }
      const ticker = setInterval(() => {
        try { controller.enqueue(encoder.encode(": ping\n\n")); } catch (e) { swallow("worker.streaming", e); }
      }, 25000);
      const reader = upstreamBody.getReader();
      try {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          controller.enqueue(value);
        }
      } catch (err) {
        try {
          controller.enqueue(encoder.encode(`data: ${JSON.stringify({ error: String(err?.message || err) })}\n\n`));
        } catch (e) { swallow("worker.streaming", e); }
      } finally {
        clearInterval(ticker);
        try { controller.close(); } catch (e) { swallow("worker.streaming", e); }
      }
    },
    cancel(reason) {
      try { upstreamBody.cancel(reason); } catch (e) { swallow("worker.streaming", e); }
    },
  });
}
