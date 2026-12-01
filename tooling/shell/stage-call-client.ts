/* public/shared/panel/stage-call-client.js — 画布页侧的 stage_call 协议（外部页用）
   ─────────────────────────────────────────────────────────────────────
   真源：tooling/shell/stage-call-client.ts；本文件是 tooling/l0/emit.mjs 的类型剥离产物
   （`node tooling/l0/emit.mjs --write`），勿直接改产物。URL 与文件内容语义保持不变，
   跨源外部页仍然只引这一个文件。

   什么时候需要它：
     · host-html（srcdoc）与 trusted（同源 URL）的画布，宿主会自动注入这段协议，
       页面**什么都不用做**，只挂 window.__stage 即可。
     · external（跨源页面）宿主注入不进去（读不到别人的 document），此时在页面里引一次：
         <script src="http://127.0.0.1:8787/shared/panel/stage-call-client.js"></script>

   登记豁免（E4，2026-11-26）：这是跨源外部页直接 <script src> 的协议胶水，不在 boot 清单、
   不迁 services（迁了会改外部页契约，第三方页必须继续能只引这一个文件）。它不是业务逻辑，
   改动前必须同步宿主注入副本（services/panel/panel-frame.ts）与 i18n 报错文案。

   用法：
     window.__stage = { 打招呼: function(名字){ return "你好 " + 名字; } };
     之后 agent 就能 stage_call({fn:"打招呼", args:["世界"]})。

   协议（和宿主注入的那份逐字节同义）：
     收 {__panel:1, type:"call", data:{id, fn, args}}
     回 {__panel:1, type:"call-result", data:{id, ok, result | error}}
     args 是**位置参数**，等价于 fn(...args)。

   类型面放在文件末尾（`export type` + `declare const window`）：剥离后只剩尾部空行，
   产物里不会夹一串类型块留下的空行。没有 any / as / 抑制注释。
   ───────────────────────────────────────────────────────────────────── */

(function () {
  /** 跨文档回复里的错误文本：Error 取 message，其余按 String 归一（与原 `(v && v.message) || v` 同义）。
      放在 IIFE 内：外部页的全局作用域不能被这个片段多出任何名字。 */
  function messageOf(value: unknown): string {
    if (value && typeof value === "object" && "message" in value) return String(value.message);
    return String(value);
  }

  if (window.__stageCall) return;
  window.__stageCall = 1;
  window.addEventListener("message", function (e) {
    var d = e.data;
    if (!d || d.__panel !== 1 || d.type !== "call") return;
    var id = d.data && d.data.id, fn = d.data && d.data.fn;
    var reply: ReplyFn = function (ok, v) {
      try {
        parent.postMessage({ __panel: 1, type: "call-result", data: {
          id: id, ok: ok,
          result: ok ? v : undefined,
          error: ok ? undefined : messageOf(v)
        } }, "*");
      } catch (_e) {}
    };
    var f = window.__stage && window.__stage[fn];
    if (typeof f !== "function") {
      return reply(false, "这个页面没有注册函数「" + fn + "」。可用：" + (Object.keys(window.__stage || {}).join(" / ") || "（无）"));
    }
    try {
      var a = d.data.args;
      var out = f.apply(null, (a == null) ? [] : (Array.isArray(a) ? a : [a]));
      if (out && typeof out.then === "function") out.then(function (x) { reply(true, x); }, function (er) { reply(false, er); });
      else reply(true, out);
    } catch (er) { reply(false, er); }
  });
})();

export type StageCallWindow = Window & {
  __stageCall?: number;
  __stage?: Record<string, unknown>;
};

type ReplyFn = (ok: boolean, v: unknown) => void;

declare const window: StageCallWindow;
