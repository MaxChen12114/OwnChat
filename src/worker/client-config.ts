// src/worker/client-config.ts — GET /config.js：模型表/价格/上下文窗口与候选池覆盖脚本。
import {
  MODELS_FREE,
  MODELS_FAST,
  DEFAULT_MODEL_FREE,
  DEFAULT_MODEL_FAST,
  DEEPSEEK_PRICING,
  DEEPSEEK_PRICING_DEFAULT,
  CTX_EXACT,
  CTX_HINTS,
} from "../model/data.ts";
import { baseIds, neutralIds } from "../prompts/registry.ts";

// 下发给前端的「候选池覆盖」小脑袋。随 /config.js 一起在最早期执行(早于 app.js 建下拉),
// 把本机最近一次拉到的模型池(LS cfw_models_free_v1 / cfw_models_fast_v1)盖到 APP_MODELS_*上。
// 没拉到过任何模型 → 保持内置兜底表(即厂商默认模型),不会出现空下拉。
// 键值自 2026-12 起是模型目录写入的版本化缓存信封({v,at,models});裸数组是旧格式,一并读。
// 注: 这段用数组 + join("\n") 拼,不用多行模板字符串 —— 避免镜像/搬运过程中换行被吃掉导致下发的 JS 挤成一行报错。
const MODEL_POOL_OVERRIDE_JS = [
  ';(function () {',
  '  function pool(k) {',
  '    try {',
  '      var a = JSON.parse(localStorage.getItem(k) || "[]");',
  '      if (a && !Array.isArray(a) && Array.isArray(a.models)) a = a.models;',
  '      if (!Array.isArray(a)) return [];',
  '      return a.map(function (m) { return (typeof m === "string") ? { id: m, label: (m.indexOf("/") >= 0 ? m.split("/").pop() : m) } : m; }).filter(function (m) { return m && m.id; });',
  '    } catch (e) { return []; }',
  '  }',
  '  var f = pool("cfw_models_free_v1"), s = pool("cfw_models_fast_v1");',
  '  if (f.length) window.APP_MODELS_FREE = f;',
  '  if (s.length) window.APP_MODELS_FAST = s;',
  '  function has(list, id) { return (list || []).some(function (m) { return m.id === id; }); }',
  '  if (window.APP_MODELS_FREE.length && !has(window.APP_MODELS_FREE, window.APP_DEFAULT_MODEL_FREE)) window.APP_DEFAULT_MODEL_FREE = window.APP_MODELS_FREE[0].id;',
  '  if (window.APP_MODELS_FAST.length && !has(window.APP_MODELS_FAST, window.APP_DEFAULT_MODEL_FAST)) window.APP_DEFAULT_MODEL_FAST = window.APP_MODELS_FAST[0].id;',
  '  if (!window.providersSvc) {',
  '    try {',
  '      var cur = localStorage.getItem("cfw_model");',
  '      // 上次选的模型已不在池里(改了池 / 源站下线了这个版本) → 清掉,自动回落厂商默认',
  '      // 2026-11-06: 有 providersSvc(批 E1)时跳过 —— 模型清单在 cfw_providers_v3,不是旧池;',
  '      // 旧逻辑会把当前模型误清,导致刷新后顶栏回落 deepseek-flash。有效性由 app.js initModels 校验。',
  '      if (cur && !has(window.APP_MODELS_FREE, cur) && !has(window.APP_MODELS_FAST, cur)) localStorage.removeItem("cfw_model");',
  '    } catch (e) {}',
  '  }',
  '})();',
].join("\n");

export function clientConfigJs() {
  const free = MODELS_FREE.map((m) => ({ id: m.id, label: m.label }));
  const fast = MODELS_FAST.map((m) => ({ id: m.id, label: m.label }));
  return [
    `window.APP_MODELS_FREE = ${JSON.stringify(free, null, 2)};`,
    `window.APP_MODELS_FAST = ${JSON.stringify(fast, null, 2)};`,
    `window.APP_DEFAULT_MODEL_FREE = ${JSON.stringify(DEFAULT_MODEL_FREE)};`,
    `window.APP_DEFAULT_MODEL_FAST = ${JSON.stringify(DEFAULT_MODEL_FAST)};`,
    `window.DEEPSEEK_PRICING = ${JSON.stringify(DEEPSEEK_PRICING || {}, null, 2)};`,
    // 候选池改造: 前端可能遇到价格表里没有的新模型名,给一个兜底价避免计费算成 0
    `window.DEEPSEEK_PRICING_DEFAULT = ${JSON.stringify(DEEPSEEK_PRICING_DEFAULT || {})};`,
    // 模型上下文窗口表(上游 /v1/models 不返回该字段,只能由 worker 配置下发)
    `window.APP_CTX_EXACT = ${JSON.stringify(CTX_EXACT || {})};`,
    `window.APP_CTX_HINTS = ${JSON.stringify(CTX_HINTS || [])};`,
    // 解限底座版本候选(来自 bases/index.js 的自动发现注册表)。
    // 只下发 id 列表、不下发文本 —— 锁定时前端本就整块不渲染,文本也只在解锁态才会进 system。
    `window.APP_BASE_IDS = ${JSON.stringify(baseIds())};`,
    // 锁定态的基础行为准则候选（neutrals/ 注册表）。同样只发 id，不发文本。
    `window.APP_NEUTRAL_IDS = ${JSON.stringify(neutralIds())};`,
    MODEL_POOL_OVERRIDE_JS,
  ].join("\n");
}
