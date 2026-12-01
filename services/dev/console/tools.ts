/**
 * The `io_list` / `io_read` / `io_search` agent tools: read-back over the same persisted records the
 * Dev Panel shows.
 *
 * Why registration is gated: the tools are registered on every boot, but with developer mode (or the
 * user's own 落盘 switch) off they cost nothing — the same switch that decides whether records exist
 * decides whether the tools are worth defining. Records carry full conversation payloads across all
 * conversations, which is exactly the visibility a human has when opening the panel.
 * @module services/dev/console/tools
 */
import type { DevIo } from "./io";
import { IO_KEEP, findByIdPrefix, fmtRecord, ioWindow } from "../console";
import { arrOf, recOf, strOf } from "./values";

/** The registry is the tool layer's object; the guard is the original's `typeof registry.define`. */
function registryOf(value: unknown): { define: Function } | null {
  if (!value || typeof value !== "object" || !("define" in value) || typeof value.define !== "function") return null;
  return { define: value.define };
}

function toolList(io: DevIo): Record<string, unknown> {
  return {
    name: "io_list",
    description: "列出已落盘的模型 I/O 记录(最近≤50 条,与 设置→开发者 Dev Panel 同一份数据)。查「上一轮实际发了什么/回了什么」的入口;单条详情用 io_read。",
    parameters: { type: "object", properties: { limit: { type: "number", description: "可选:最多列几条,默认 20,最大 50" } }, additionalProperties: false },
    run: async function (args: unknown): Promise<string> {
      const rec = recOf(args);
      const recs = await io.readAll(Math.min(50, Math.max(1, parseInt(String(rec.limit || 20), 10) || 20)));
      if (!recs.length) return "没有落盘记录(开发者模式未开,或还没有请求)。";
      const out = ["共 " + recs.length + " 条(新→旧):"];
      recs.forEach(function (r) {
        out.push(fmtRecord(r));
      });
      out.push("读单条:io_read(传 # 后面的完整 id);找内容用 io_search。");
      return out.join("\n");
    },
  };
}

function toolRead(io: DevIo): Record<string, unknown> {
  return {
    name: "io_read",
    description: "按 id 读单条落盘 I/O 记录。part=summary(默认:元信息+消息清单+回复摘录)/payload(完整出站请求 JSON)/content(回复正文)/reasoning(思考)/raw(入站原始流)。单条可达 40 万字符,超长用 start/len 分窗,按 nextStart 续读。",
    parameters: { type: "object", properties: { id: { type: "string", description: "记录 id(io_list 输出 # 后面的串,可只传前缀)" }, part: { type: "string", description: "可选:summary(默认)/payload/content/reasoning/raw" }, start: { type: "number", description: "可选:字符窗口起点,默认 1" }, len: { type: "number", description: "可选:窗口长度,默认 3000,最大 8000" } }, required: ["id"], additionalProperties: false },
    run: async function (args: unknown): Promise<string> {
      const rec = recOf(args);
      const recs = await io.readAll(IO_KEEP);
      const r = findByIdPrefix(recs, rec.id);
      if (!r) return "找不到记录(用 io_list 查现有 id;库最多留 50 条,更旧的已被删)。";
      const part = String(rec.part || "summary").toLowerCase();
      if (part === "summary") {
        const out = [fmtRecord(r)];
        const payload = recOf(r.payload);
        const msgs = arrOf(payload.messages);
        out.push("消息清单(" + msgs.length + " 条):");
        msgs.slice(0, 30).forEach(function (m, i) {
          const content = recOf(m).content;
          const t = content == null ? "" : content;
          const tLen = Array.isArray(t) ? t.length : 0;
          const preview = typeof t === "string" ? t.replace(/\s+/g, " ").slice(0, 120) : "[非文本内容 " + tLen + " 段]";
          out.push("  [" + i + "] " + String(recOf(m).role || "?") + ": " + preview);
        });
        if (msgs.length > 30) out.push("  …(还有 " + (msgs.length - 30) + " 条;完整请求用 part=payload)");
        if (r.error) out.push("错误:" + String(r.error) + (r.errorBody ? " / " + String(r.errorBody).slice(0, 300) : ""));
        out.push("回复正文(" + strOf(r.content).length + " 字符):" + strOf(r.content).replace(/\s+/g, " ").slice(0, 1200));
        if (r.reasoning) out.push("思考(" + String(r.reasoning).length + " 字符):" + strOf(r.reasoning).replace(/\s+/g, " ").slice(0, 600));
        if (r.usage) out.push("usage:" + JSON.stringify(r.usage));
        return out.join("\n");
      }
      let body: unknown = null;
      if (part === "payload") {
        try {
          body = JSON.stringify(r.payload, null, 1);
        } catch (e) {
          body = String(e);
        }
      } else if (part === "content") body = r.content;
      else if (part === "reasoning") body = r.reasoning;
      else if (part === "raw") body = r.raw;
      if (body == null) return "未知 part:" + part + "(可用 summary/payload/content/reasoning/raw)";
      const w = ioWindow(body, rec.start, rec.len);
      return "[" + part + " 共 " + w.total + " 字符,本窗 " + w.text.length + " 字符" + (w.next ? (";续读 start=" + w.next) : "") + "]\n" + w.text;
    },
  };
}

function toolSearch(io: DevIo): Record<string, unknown> {
  return {
    name: "io_search",
    description: "在最近 ≤50 条落盘 I/O 记录里按关键词搜索(匹配请求 payload/回复正文/思考/原始流,不区分大小写)。排查「哪一轮提到过 X」时用;命中给记录行 + 上下文摘录。",
    parameters: { type: "object", properties: { query: { type: "string", description: "关键词(字面匹配,不区分大小写)" }, max: { type: "number", description: "可选:最多返回几条命中,默认 10,最大 20" } }, required: ["query"], additionalProperties: false },
    run: async function (args: unknown): Promise<string> {
      const rec = recOf(args);
      const q = String(rec.query || "").trim();
      if (!q) return "缺少 query";
      const cap = Math.min(20, Math.max(1, parseInt(String(rec.max || 10), 10) || 10));
      const needle = q.toLowerCase();
      const recs = await io.readAll(IO_KEEP);
      const hits: string[] = [];
      for (let i = 0; i < recs.length && hits.length < cap; i++) {
        const r = recs[i];
        let blob = "";
        try {
          blob = JSON.stringify(r.payload) || "";
        } catch (e) {
          blob = "";
        }
        blob += "\n" + strOf(r.content) + "\n" + strOf(r.reasoning) + "\n" + strOf(r.raw);
        const idx = blob.toLowerCase().indexOf(needle);
        if (idx < 0) continue;
        const excerpt = blob.slice(Math.max(0, idx - 80), idx + needle.length + 120).replace(/\s+/g, " ");
        hits.push(fmtRecord(r) + "\n  …" + excerpt + "…");
      }
      if (!hits.length) return "最近 " + recs.length + " 条记录里没有命中「" + q + "」。";
      return "命中 " + hits.length + " 条:\n" + hits.join("\n");
    },
  };
}

/**
 * Build the contract the console publishes as `hostApi.provide("ioTools", …)`.
 * @param io - the record store.
 * @returns The `defineTools` entry the agent registry calls once per boot.
 */
export function createIoTools(io: DevIo): { defineTools(registry: unknown): void } {
  function defineTools(registry: unknown): void {
    const target = registryOf(registry);
    if (!target) return;
    if (!io.recordOn()) return;
    target.define.call(target, toolList(io));
    target.define.call(target, toolRead(io));
    target.define.call(target, toolSearch(io));
  }
  return { defineTools: defineTools };
}
