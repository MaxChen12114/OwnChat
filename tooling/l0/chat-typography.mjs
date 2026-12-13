#!/usr/bin/env node
// tooling/l0/chat-typography.mjs — 把 services/ui/chat-appearance-rules.ts 的排版常量渲染进
// index.html 的 <head> 守卫段（`chat-typography:begin` … `chat-typography:end` 之间）。
//
// 为什么需要生成这一步，而不是让头脚本自己读：
//   那段代码在 <head> 里同步执行，唯一目的就是在首帧之前把字号/字体/特效贴到 <html> 上——
//   任何 import、任何额外请求都来不及。所以它必须是内联字面量。而「内联字面量」正是
//   2026-12-06 那次事故的形状：头脚本允许 12–28，面板与 normalizeFontSize 只允许 12–22，
//   存 28 会先按 28 渲染、再被面板静默改回 13，全程不报错。
//   把区间写死在两个地方，就一定会再分叉一次；所以这里让它**只有一个源头**：
//   权威是 chat-appearance-rules.ts，index.html 里的那段是它的产物。
//
// 设计取舍：
//   · 解析 TS 而不是 import TS —— Node 20 的 CI 没有 stripTypeScriptTypes，import 会直接失败。
//     这里用正则按名字抓 `key/min/max/fallback/values/maxLen`，抓不到就**红**（fail-closed），
//     绝不静默退回默认值：一个猜出来的区间比没有区间更危险。
//   · 只重写标记之间，标记之外一个字节不动 —— 头脚本里还压着 hide-msg-actions 等无关规则。
//   · 幂等：同一份权威渲染两次必须逐字节相同，这也是 --check 判据。
//
// 用法（由 tooling/l0/build.mjs 调用，不单独跑）：
//   renderChatTypography(html, rulesSource) -> { html, changed }
// 判据：渲染结果与原文不同即 changed；调用方负责写盘与幂等自检。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
/** 权威源（相对仓库根）。 */
export const RULES_REL = "services/ui/chat-appearance-rules.ts";
export const BEGIN = "// chat-typography:begin";
export const END = "// chat-typography:end";

/** 从权威源里抓一个 `export const NAME = { ... }` 字面量的字段。抓不到就抛，不猜。 */
function field(src, constName, key) {
  const blockStart = src.indexOf("export const " + constName + " = {");
  if (blockStart < 0) throw new Error("chat-typography: " + RULES_REL + " 缺 " + constName);
  const blockEnd = src.indexOf("}", blockStart);
  if (blockEnd < 0) throw new Error("chat-typography: " + constName + " 的块没闭合");
  const block = src.slice(blockStart, blockEnd);
  const num = new RegExp("\\b" + key + "\\s*:\\s*(-?\\d+)").exec(block);
  if (num) return Number(num[1]);
  const str = new RegExp("\\b" + key + '\\s*:\\s*"([^"]*)"').exec(block);
  if (str) return str[1];
  const arr = new RegExp("\\b" + key + "\\s*:\\s*\\[([^\\]]*)\\]").exec(block);
  if (arr) return arr[1].split(",").map((s) => s.trim().replace(/^["']|["']$/g, "")).filter(Boolean);
  throw new Error("chat-typography: " + constName + " 缺字段 " + key);
}

/** 读出全部需要的常量。缺任何一个都抛（fail-closed）。 */
export function readRules(src) {
  const size = {
    key: field(src, "CHAT_FONT_SIZE", "key"),
    min: field(src, "CHAT_FONT_SIZE", "min"),
    max: field(src, "CHAT_FONT_SIZE", "max"),
    fallback: field(src, "CHAT_FONT_SIZE", "fallback"),
  };
  const family = { key: field(src, "CHAT_FONT_FAMILY", "key"), maxLen: field(src, "CHAT_FONT_FAMILY", "maxLen") };
  const fx = { key: field(src, "CHAT_TEXT_FX", "key"), values: field(src, "CHAT_TEXT_FX", "values") };
  if (typeof size.min !== "number" || typeof size.max !== "number") throw new Error("chat-typography: 区间的 min/max 不是数字");
  if (size.min >= size.max) throw new Error("chat-typography: 区间 min >= max");
  if (!Array.isArray(fx.values) || fx.values.length < 2) throw new Error("chat-typography: 特效白名单为空或不是数组");
  return { size, family, fx };
}

/** 渲染段内代码（缩进与周边保持一致：8 空格，因为它坐在 head 的 IIFE 里）。 */
function renderBlock(r) {
  const I = "        ";
  // 非默认值才写属性 —— 默认档（values[0]，即 "off"）必须什么都不写，否则 html 上会多一个
  // data-text-fx="off"，与「从未设置过」不再是同一状态（CSS 里 [data-text-fx="off"] 存在与否
  // 有区别）。白名单判定用排除法：只认 values 里除默认以外的值。
  const nonDefault = r.fx.values.slice(1);
  const fxCheck = nonDefault.map((v) => "fx === '" + v + "'").join(" || ");
  return [
    I + BEGIN + " —— 这段由 tooling/l0/build.mjs 从",
    I + "// " + RULES_REL + " 重写（key/区间/默认值/白名单/字长上限），",
    I + "// 不要手改：改权威文件，再跑 node tooling/l0/build.mjs --write。",
    I + "// 为什么必须是生成而不是手写：它在 <head> 里同步执行，任何 import 都来不及 ——",
    I + "// 它的全部意义就是在首帧之前把排版定下来。生成是唯一能让它与运行期共用一份定义的办法。",
    I + "// 2026-12-06 之前这里允许 12–28，而面板与归一化只允许 12–22：存 28 会先按 28 渲染，",
    I + "// 再被面板静默改回 13。区间现在统一由权威文件决定。",
    I + "var fs = parseInt(ls.getItem('" + r.size.key + "') || '" + r.size.fallback + "', 10);",
    I + "if (fs >= " + r.size.min + " && fs <= " + r.size.max + ") html.style.setProperty('--chat-font-size', fs + 'px');",
    I + "var ff = ls.getItem('" + r.family.key + "') || '';",
    I + "// Same sanitisation as sanitizeFontFamily (control chars + ; { } < >); empty means",
    I + "// the default sans stack from styles.css :root.",
    I + "ff = ff.replace(/[\\u0000-\\u001f\\u007f]/g, '').replace(/[;{}<>]/g, '').slice(0, " + r.family.maxLen + ").trim();",
    I + "if (ff) html.style.setProperty('--chat-font-family', ff);",
    I + "// 2026-11-12 主题与文字：文字特效也要 FOUC-safe（否则刷新后会闪一下无特效）",
    I + "var fx = ls.getItem('" + r.fx.key + "');",
    I + "if (" + fxCheck + ") html.setAttribute('data-text-fx', fx);",
    I + END,
  ].join("\n");
}

/**
 * 把 html 里的标记段重渲染。
 *
 * 缺标记时的行为（2026-12-06 修正）：返回 `{ html, changed: false, present: false }`，而不是抛。
 * 理由：`build.mjs` 也跑在测试 fixture 上（test/l0-build、l0-manifest、codemap 各自造一个
 * 极小的 index.html），那些页面天然没有本标记 —— 在那里抛错会让「与本段无关的」测试全红，
 * 把一个局部约定升级成全局前置条件。真页面的保障交给门禁：
 * test/chat-typography-single-source.test.mjs 断言 public/index.html **必须**有标记，
 * 所以「真页面丢了标记」仍然会红，只是红在正确的地方。
 * @returns {{ html: string, changed: boolean, present: boolean }}
 */
export function renderChatTypography(html, rulesSrc) {
  const beginAt = html.indexOf(BEGIN);
  const endAt = html.indexOf(END);
  if (beginAt < 0 || endAt < 0 || endAt < beginAt) {
    return { html, changed: false, present: false };
  }
  // 标记所在行的行首（保留缩进与前面内容）；结束位置取 END 行尾之后。
  const lineStart = html.lastIndexOf("\n", beginAt) + 1;
  const endLineEnd = html.indexOf("\n", endAt + END.length);
  const stop = endLineEnd < 0 ? html.length : endLineEnd;
  const next = html.slice(0, lineStart) + renderBlock(readRules(rulesSrc)) + html.slice(stop);
  return { html: next, changed: next !== html, present: true };
}

/** 读权威文件 + 渲染，给 build.mjs 用。 */
export function renderChatTypographyFromDisk(root) {
  const rulesAbs = path.join(root, RULES_REL);
  const src = fs.readFileSync(rulesAbs, "utf8");
  return (html) => renderChatTypography(html, src);
}

/**
 * 一次完成「按需重渲染 + 幂等自检」，返回最终文本。build.mjs 里只留一行调用。
 *
 * 为什么抽到这里：build.mjs 有 ≤300 行的单元上限（test/l0-build 的硬断言），而排版段的
 * 渲染、写盘前串联、读回自检一共十几行。这些东西本来就是本模块的知识，住在 build.mjs
 * 里只是把「渲染器」和「它自己的一致性检查」拆到了两个文件。
 *
 * @param html - 已含 boot 行更新的完整页面文本（调用方先做 boot 行替换）。
 * @param typoBefore - 写盘前那次渲染的结果（`{ changed }`），用来决定是否需要重渲染。
 * @param render - `renderChatTypographyFromDisk(root)` 的返回值。
 * @returns 最终要写盘的文本；幂等失败时抛错（调用方据此 exit 1）。
 */
export function settleTypography(html, typoBefore, render) {
  const final = typoBefore.changed ? render(html).html : html;
  const again = render(final);
  if (again.changed) {
    throw new Error("排版段不幂等（渲染与写入不同源）");
  }
  return final;
}
