/**
 * Settings and model tools: theme, model tier, the everyday switches and the prompt editor.
 *
 * These four stay in the bundle on purpose. Their real logic is the page's own timing — a click
 * that rebuilds `#modelSel` options across one tick, a checkbox whose change handler owns the
 * in-memory state, a facade open call — not a portable rule that could live in a service. The
 * page ports still arrive explicitly, so nothing below names `window`.
 * @module services/tools/agent/tools/settings
 */
import type { ToolsFamily } from "./deps";
import {
  AGENT_MODE_KEY,
  DEV_MODE_KEY,
  MODE_KEY,
  REPLY_STYLE_KEY,
  SYNC_CHAT_KEY,
  THINKING_KEY,
  asButton,
  asCheckbox,
  asSelect,
} from "./deps";

export function mountSettingsTools(family: ToolsFamily): void {
  const { deps, define } = family;
  const themeFactory = deps.services.themeFactory();
  const themeTools = themeFactory ? themeFactory({ theme: deps.services.theme }) : null;

  define({
    name: "set_theme",
    destructive: true, // changes the global appearance
    description:
      "切换界面主题外观(设置·外观风格)。style: minimal(极简) / glass(玻璃) / candle(烛夜私语) / ;scheme: dark(暗) / light(亮)。两者都可选,只传需要改的项。(2026-10-06: 主题与 NSFW 等级无联动；cfw_nsfw_mode_v1 只服务图像侧与主题伪装联动。)",
    parameters: {
      type: "object",
      properties: {
        style: { type: "string", enum: ["minimal", "glass", "candle"], description: "主题风格,可选" },
        scheme: { type: "string", enum: ["dark", "light"], description: "明暗,可选" },
      },
    },
    async run(args) {
      if (!themeTools) return { ok: false, error: "主题工具未加载（services/tools/agent/theme/index.js）" };
      return themeTools.setTheme(args);
    },
  });

  define({
    name: "set_model",
    destructive: true, // changes the active model for every following request
    description:
      "切换聊天用的模型档位与具体模型。mode: free(免费档,默认 NVIDIA NIM) / fast(快速档,默认 DeepSeek 官方,按量计费;渠道与默认模型在「设置→模型 API」配置)。可选 model=具体模型 id(须属于该档位的模型列表;会先切 mode 再设 model)。不传 model 只切档位、用该档默认模型。",
    parameters: {
      type: "object",
      properties: {
        mode: { type: "string", enum: ["free", "fast"], description: "模型档位" },
        model: { type: "string", description: "可选:具体模型 id(须在该档位列表中)" },
      },
      required: ["mode"],
    },
    async run(args) {
      const doc = deps.document();
      if (!doc) return { ok: false, error: "无 document,非浏览器环境" };
      const mode = args && args.mode;
      if (mode !== "free" && mode !== "fast") return { ok: false, error: "mode 只能是 free/fast" };
      const curMode = deps.storage.get(MODE_KEY) === "fast" ? "fast" : "free";
      const toggle = doc.getElementById("modeToggle");
      if (curMode !== mode) {
        if (!toggle) return { ok: false, error: "找不到模式切换按钮 (#modeToggle)" };
        toggle.click(); // applyMode → rebuilds #modelSel options
        // applyMode rebuilds the options across one event-loop tick; yield it before reading the
        // select, or the write lands and the read-back reports the previous tier's model.
        await new Promise(function (r) { setTimeout(r, 0) });
      }
      const sel = asSelect(doc.getElementById("modelSel"));
      let chosen = null;
      if (args && typeof args.model === "string" && args.model) {
        if (!sel) return { ok: false, error: "找不到模型下拉 (#modelSel)" };
        const ids = Array.from(sel.options).map(function (o) { return o.value });
        if (ids.indexOf(args.model) < 0) return { ok: false, error: "模型 " + args.model + " 不在 " + mode + " 档位列表中;可选 " + ids.join(", ") };
        sel.value = args.model;
        try { sel.dispatchEvent(new Event("change")) } catch (e) { swallow("tools.agent.tools.settings", e); }
        chosen = args.model;
      } else if (sel) {
        chosen = sel.value;
      }
      const models = sel ? Array.from(sel.options).map(function (o) { return { id: o.value, label: o.textContent } }) : [];
      return { ok: true, mode: mode, model: chosen, available: models };
    },
  });

  define({
    name: "manage_settings",
    destructive: (a) => !!a && a.action !== "get" && a.action !== "list",
    description:
      "读写常用对话设置开关。action=get 读当前全部;action=set 改一项(需 key + value)。" +
      // strictRoleplay / nsfwLevel are deliberately absent: adult content is derived from the
      // private-mode lock state (unlock.js / worker.js), so an agent writing cfw_nsfw_mode_v1 would
      // fight the lock — the write takes no effect and the next reload overwrites it.
      "可用 key:agentMode(bool,Agent 工具模式)、thinking(bool,深度思考·仅快速档)、replyStyle(default|wechat|verbose,回复风格)、syncChat(bool,同步聊天历史)、devMode(bool,开发者模式)。",
    parameters: {
      type: "object",
      properties: {
        action: { type: "string", enum: ["get", "set"], description: "get 读 / set 改" },
        key: { type: "string", enum: ["agentMode", "thinking", "replyStyle", "syncChat", "devMode"], description: "set 时必填:要改的设置项" },
        value: { description: "set 时必填:布尔(开关)/字符串(replyStyle)" },
      },
      required: ["action"],
    },
    async run(args) {
      const dev = deps.services.dev();
      const doc = deps.document();
      const lsGet = function (k: string, d: string) {
        const v = deps.storage.get(k);
        return v == null ? d : v;
      };
      const lsSet = function (k: string, v: string) { deps.storage.set(k, v) };
      function snapshot() {
        return {
          agentMode: dev && dev.isAgentMode ? dev.isAgentMode() : (lsGet(AGENT_MODE_KEY, "0") === "1"),
          thinking: lsGet(THINKING_KEY, "0") === "1",
          replyStyle: dev && dev.getReplyStyle ? dev.getReplyStyle() : lsGet(REPLY_STYLE_KEY, "default"),
          syncChat: lsGet(SYNC_CHAT_KEY, "0") === "1",
          devMode: dev && dev.isDevMode ? dev.isDevMode() : (lsGet(DEV_MODE_KEY, "0") === "1"),
        };
      }
      const action = args && args.action;
      if (action === "get") return { ok: true, settings: snapshot() };
      if (action !== "set") return { ok: false, error: "未知 action: " + action };
      const key = args && args.key;
      if (!key) return { ok: false, error: "set 需要 key" };
      const val = args ? args.value : undefined;
      const asBool = function (v: unknown) { return v === true || v === "true" || v === 1 || v === "1" };
      try {
        switch (key) {
          case "agentMode":
            if (dev && dev.setAgentMode) dev.setAgentMode(asBool(val)); else lsSet(AGENT_MODE_KEY, asBool(val) ? "1" : "0");
            break;
          case "devMode":
            if (dev && dev.setDevMode) dev.setDevMode(asBool(val)); else lsSet(DEV_MODE_KEY, asBool(val) ? "1" : "0");
            break;
          case "replyStyle": {
            const rs = (val === "wechat" || val === "verbose") ? val : "default";
            if (dev && dev.setReplyStyle) dev.setReplyStyle(rs); else lsSet(REPLY_STYLE_KEY, rs);
            break;
          }
          case "thinking": {
            const want = asBool(val);
            const tt = doc && asButton(doc.getElementById("thinkToggle"));
            const cur = lsGet(THINKING_KEY, "0") === "1";
            // The in-memory flag only flips through #thinkToggle, and only the fast tier honours it.
            if (tt && !tt.disabled && cur !== want) tt.click();
            else lsSet(THINKING_KEY, want ? "1" : "0");
            break;
          }
          case "syncChat": {
            const want = asBool(val);
            lsSet(SYNC_CHAT_KEY, want ? "1" : "0");
            const sc = doc && asCheckbox(doc.getElementById("syncIncludeChatToggle"));
            if (sc && sc.checked !== want) { sc.checked = want; try { sc.dispatchEvent(new Event("change")) } catch (e) { swallow("tools.agent.tools.settings", e); } }
            break;
          }
          default:
            return { ok: false, error: "未知 key: " + key };
        }
      } catch (e) {
        return { ok: false, error: "设置失败: " + (e && e.message ? e.message : String(e)) };
      }
      return { ok: true, key: key, settings: snapshot() };
    },
  });

  define({
    name: "open_editor",
    description:
      "打开提示词编辑器(指令模块 / 角色 / 设定集 的统一编辑中枢)。tab 可选:preset(指令模块) / character(角色) / world(设定集)。不传则打开默认 tab。",
    parameters: {
      type: "object",
      properties: {
        tab: { type: "string", description: "可选:要打开的标签页(preset=指令模块 / character=角色 / world=设定集)" },
      },
    },
    async run(args) {
      // 2026-12-16 boot 分层：prompt-editor 是延迟模块。工具是最容易被忽略的入口（用户从没点过
      // 侧栏按钮也可能让 agent 打开编辑器），所以先按组加载再取门面。
      try {
        await deps.services.ensureGroup("promptEditor");
      } catch (e) {
        /* the loader already logged the failing URL; the null-facade answer below stays accurate */
      }
      const ue = deps.services.promptEditor();
      if (!ue || typeof ue.open !== "function") return { ok: false, error: "提示词编辑器未就绪（prompt-editor 未加载）" };
      try {
        ue.open(args && args.tab ? args.tab : undefined);
        return { ok: true, opened: true, tab: (args && args.tab) || "default" };
      } catch (e) {
        return { ok: false, error: "打开编辑器失败: " + (e && e.message ? e.message : String(e)) };
      }
    },
  });
}
