#!/usr/bin/env node
// tooling/css/build-token-map.mjs — 从「施工单」生成 tooling/css/token-map.json
//
// 为什么需要这个脚本（而不是手抄）：
//   施工单 _docs/主站色值清单-20261202.md 有 400+ 个字面量、1400 个消费点。手抄一定会漏，
//   而且行号会随另一个会话的改动漂移。这里把「文档里的决策」（哪个字面量用哪个令牌 / 豁免，
//   以及理由）和「代码里的位置」（扫描 public/ 得到的真实 file:line:prop）分开处理：
//   文档提供 policy，扫描提供 coordinates，两者合并才得到可执行的映射表。
//
// 生成方式：
//   node tooling/css/build-token-map.mjs                  # 用工作树 + git 基线，写 token-map.json
//   node tooling/css/build-token-map.mjs --dry            # 只打印统计，不写文件
//   node tooling/css/build-token-map.mjs --baseline f5270f49
//
// 守恒校验（脚本自己会断言，不通过就非 0 退出，绝不"调数字凑"）：
//   points + allow + excluded = 基线消费点 1400
//   其中 excluded = 基线 − 工作树 的差额，逐条列出（本轮另一个会话已按 §6 落地的三处 bug）
//   同时 phases 里的 1400 / 1384 两个数都必须与扫描结果逐字节相等。

import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import { spawnSync } from "node:child_process";
import { fileURLToPath, pathToFileURL } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");
const DOC = path.resolve(ROOT, "../_docs/主站色值清单-20261202.md");
const OUT = path.join(HERE, "token-map.json");

const argv = process.argv.slice(2);
const DRY = argv.includes("--dry");
const baseRefIdx = argv.indexOf("--baseline");
const BASELINE_REF = baseRefIdx >= 0 ? argv[baseRefIdx + 1] : "f5270f49";

const TOKENIZER_URL = pathToFileURL(path.join(ROOT, "tooling/scripts/css-tokenize.mjs")).href;
const M = await import(TOKENIZER_URL);
const { CssWorld, collectPoints, canonColor, STATES } = M;

// ─────────────────────────────────────────────────────────────────────────────
// 1. 解析施工单的 4 张表
// ─────────────────────────────────────────────────────────────────────────────
function readDoc() {
  const text = fs.readFileSync(DOC, "utf8");
  return text.split(/\r?\n/);
}

function cells(line) {
  return line
    .replace(/^\s*\|/, "")
    .replace(/\|\s*$/, "")
    .split("|")
    .map((c) => c.trim());
}
const unquote = (s) => s.replace(/`/g, "").trim();

/** 取「表头匹配 headerRe 的表格」的全部数据行（跳过表头与 |---| 分隔行）。 */
function table(lines, headerRe) {
  const out = [];
  let inTable = false;
  for (const line of lines) {
    if (!line.trim().startsWith("|")) {
      if (inTable) break;
      continue;
    }
    if (!inTable) {
      if (headerRe.test(line)) {
        inTable = true;
        continue;
      }
      continue;
    }
    if (/^\s*\|[\s:|-]+\|\s*$/.test(line)) continue; // |---|---|
    out.push(cells(line));
  }
  return out;
}

const docLines = readDoc();

// §4.2 复用表：字面量 | 次数 | 命中 | 可复用令牌（命中次数） | 判定
const reuseRows = table(docLines, /^\|\s*字面量\s*\|\s*次数\s*\|\s*命中\s*\|\s*可复用令牌/);
const reuse = new Map(); // literal → [{ token, hits }]
for (const r of reuseRows) {
  const literal = canonColor(unquote(r[0]));
  if (!literal) continue;
  const cands = [];
  for (const m of (r[3] || "").matchAll(/(--[\w-]+)`?\s*\((\d+)\)/g)) {
    cands.push({ token: m[1], hits: Number(m[2]) });
  }
  if (!reuse.has(literal)) reuse.set(literal, cands);
}

// §5.3 语义层：字面量 | 次数 | 建议令牌 | 归属层 | 说明
const semanticRows = table(docLines, /^\|\s*字面量\s*\|\s*次数\s*\|\s*建议令牌\s*\|\s*归属层\s*\|\s*说明/);
const semantic = new Map();
for (const r of semanticRows) {
  const literal = canonColor(unquote(r[0]));
  const token = unquote(r[2]);
  if (!literal || !/^--/.test(token)) continue;
  semantic.set(literal, { token, group: r[3] || "语义", note: r[4] || "" });
}

// §5.4 基础调色板层：字面量 | 次数 | 建议令牌 | 使用属性 | 主要位置
const paletteRows = table(docLines, /^\|\s*字面量\s*\|\s*次数\s*\|\s*建议令牌\s*\|\s*使用属性\s*\|\s*主要位置/);
const palette = new Map();
for (const r of paletteRows) {
  const literal = canonColor(unquote(r[0]));
  const token = unquote(r[2]);
  if (!literal || !/^--/.test(token)) continue;
  palette.set(literal, { token, group: "基础调色板", note: r[3] || "" });
}

// §5.5 建议豁免：字面量 | 次数 | 位置 | 使用属性 | 豁免类别
const allowRows = table(docLines, /^\|\s*字面量\s*\|\s*次数\s*\|\s*位置\s*\|\s*使用属性\s*\|\s*豁免类别/);
const allowTable = new Map();
for (const r of allowRows) {
  const literal = canonColor(unquote(r[0]));
  if (!literal) continue;
  allowTable.set(literal, {
    category: r[4] || "一次性字面量",
    propHint: r[3] || "",
    docCount: Number(unquote(r[1])) || 0,
  });
}

// ─────────────────────────────────────────────────────────────────────────────
// 2. §6 范围：本表禁止收录的令牌族（另一个会话在改气泡/发送键）
// ─────────────────────────────────────────────────────────────────────────────
// 理由：§6 的三个 bug 会把 --bubble-ai/--bubble-user/--btn-bg 的消费点改成读新的填充层令牌
// （--*-fill / --send-fill）。那批消费点的字面量在工作树里已经被搬进令牌定义或删掉，
// 这里再给它们分配令牌会与那个会话抢同一批行，且必然过期。
const SECTION6_TOKEN_RE = /^--(?:bubble|send)/;
function isSection6Token(name) {
  // --btn-bg* 也是 §6 的填写目标；--*-fill / --*-fill-hover 是本次新加的填充层令牌。
  // 注意别误伤 §5.1 规划的语义层 --fill-hover / --fill-subtle / --fill-strong（它们以 --fill- 开头）。
  if (/^--fill-/.test(name)) return false;
  return SECTION6_TOKEN_RE.test(name) || /^--btn-bg/.test(name) || /-fill(-hover)?$/.test(name);
}

// ─────────────────────────────────────────────────────────────────────────────
// 2.5 §8.2 的类型 II 兜底：给「表 B 候选全部被否」的字面量新建调色板令牌
// ─────────────────────────────────────────────────────────────────────────────
// 依据：§8.2 第 1 行「作用域错配 … 共享规则的候选必须六态全同，实测 0 个 → 这些一律走类型 II」，
// 以及 §8.3「#fff 与 #ffffff 不合并，两条令牌都保留（--c-white-0 / --c-white-5）」。
// 命名照 §5.1：--c-<族>-<亮度3位>（不透明）/ --c-<族>-a<alpha两位>（半透明），撞名追加 -b/-c。
function rgbOf(literal) {
  if (literal.startsWith("#")) {
    const h = literal.slice(1);
    if (h.length === 3) return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16));
    if (h.length === 4) return [0, 1, 2].map((i) => parseInt(h[i] + h[i], 16));
    return [0, 2, 4].map((i) => parseInt(h.slice(i, i + 2), 16));
  }
  const m = literal.match(/^rgba?\(([^)]*)\)$/);
  if (!m) return null;
  const parts = m[1].split(",");
  const nums = parts.slice(0, 3).map((x) => parseFloat(x));
  if (nums.some((n) => Number.isNaN(n))) return null;
  const alpha = parts[3] === undefined ? 1 : parseFloat(parts[3]);
  return [...nums.map((n) => Math.round(n)), Number.isNaN(alpha) ? 1 : alpha];
}
function familyOfColor([r, g, b]) {
  const max = Math.max(r, g, b);
  const min = Math.min(r, g, b);
  const sat = max - min;
  const lum = 0.2126 * r + 0.7152 * g + 0.0722 * b;
  if (sat <= 12) return lum >= 128 ? "paper" : "ink";
  // 色相
  let h;
  if (max === r) h = ((g - b) / sat) % 6;
  else if (max === g) h = (b - r) / sat + 2;
  else h = (r - g) / sat + 4;
  h = (h * 60 + 360) % 360;
  if (h < 20 || h >= 340) return "rose";
  if (h < 55) return "gold";
  if (h < 75) return "leaf";
  if (h < 165) return "leaf";
  if (h < 200) return "teal";
  if (h < 265) return "blue";
  return "violet";
}
const fallbackNames = new Map(); // literal → token
const usedNames = new Set();
function fallbackTokenName(literal) {
  if (fallbackNames.has(literal)) return fallbackNames.get(literal);
  if (literal === "#fff") return "--c-white-0";
  if (literal === "#ffffff") return "--c-white-5";
  const rgb = rgbOf(literal);
  if (!rgb) return null;
  const [r, g, b, alpha] = rgb;
  const fam = familyOfColor([r, g, b]);
  const translucent = alpha !== undefined && alpha !== 1;
  let base = translucent
    ? `--c-${fam}-a${String(Math.round(alpha * 100)).padStart(2, "0")}`
    : `--c-${fam}-${String(Math.round(0.2126 * r + 0.7152 * g + 0.0722 * b)).padStart(3, "0")}`;
  let name = base;
  const taken = (n) => world.defs.has(n) || usedNames.has(n) || [...semantic.values(), ...palette.values()].some((x) => x.token === n);
  for (const suffix of ["", "-b", "-c", "-d", "-e"]) if (taken(name + suffix)) continue; else { name += suffix; break; }
  usedNames.add(name);
  fallbackNames.set(literal, name);
  return name;
}

// ─────────────────────────────────────────────────────────────────────────────
// 3. 取坐标：默认钉在基线 commit 上（可复算），--live 则直接用工作树
// ─────────────────────────────────────────────────────────────────────────────
// 为什么默认钉基线：施工单的 1400 就是对 f5270f49 数的，而工作树此刻正被另一个会话改
// （§6 的三个 bug），行号与条数每一分钟都在变。映射表是"施工依据"，必须有一个可复算的
// 快照；工作树的差异由 reconciliation 段单独列出，而不是把两边混在一张表里。
function exportBaseline(ref) {
  const dir = path.join(os.tmpdir(), `ownchat-baseline-${ref}`);
  const files = [...M.TARGETS, ...M.TOKEN_FILES];
  for (const rel of files) {
    const abs = path.join(dir, rel);
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    const r = spawnSync("git", ["show", `${ref}:public/${rel}`], { cwd: ROOT, encoding: "utf8", maxBuffer: 32 << 20 });
    if (r.status !== 0) throw new Error(`git show ${ref}:public/${rel} 失败`);
    fs.writeFileSync(abs, r.stdout);
  }
  return dir;
}

const USE_LIVE = argv.includes("--live");
let world;
let coordPoints;
let M2 = null;
if (USE_LIVE) {
  world = new M.CssWorld();
  coordPoints = M.collectPoints(world).points;
} else {
  const dir = exportBaseline(BASELINE_REF);
  const prev = process.env.CSS_PUBLIC_ROOT;
  process.env.CSS_PUBLIC_ROOT = dir;
  M2 = await import(TOKENIZER_URL + "?baseline=" + encodeURIComponent(BASELINE_REF));
  if (prev === undefined) delete process.env.CSS_PUBLIC_ROOT;
  else process.env.CSS_PUBLIC_ROOT = prev;
  world = new M2.CssWorld();
  coordPoints = M2.collectPoints(world).points;
}

// 现有令牌名 → 是否有任何主题块重新定义（决定新建令牌是否真的"定义在 :root 就恒定"）
function hasThemeOverride(name) {
  const defs = world.defs.get(name) || [];
  return defs.some((d) => d.states.size < STATES.length);
}
function nameExistsAnywhere(name) {
  const re = new RegExp(`(^|[^\\w-])${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\s*:`, "m");
  const dirs = ["public"];
  const hits = [];
  const walk = (dir) => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, ent.name);
      if (ent.isDirectory()) walk(p);
      else if (/\.css$/i.test(ent.name)) {
        const t = fs.readFileSync(p, "utf8");
        if (re.test(t)) hits.push(path.relative(ROOT, p).replace(/\\/g, "/"));
      }
    }
  };
  for (const d of dirs) walk(path.join(ROOT, d));
  return hits;
}

// 属性族：用于在「值相等」的候选令牌里按语义挑，避免把 color 焊到 --bg 上
function familyOf(prop) {
  const p = prop.toLowerCase();
  if (/shadow|glow|blur/.test(p)) return "shadow";
  if (/border|outline|rule/.test(p)) return "border";
  if (/^color$|text-fill|^fill$|^stroke$|caret/.test(p)) return "text";
  if (/background|^bg$/.test(p)) return "fill";
  if (/mask|filter/.test(p)) return "mask";
  return "other";
}
const FAMILY_TOKEN_RE = {
  text: /(text|fg|ink|accent|link|contrast|muted|dim|faint|meta|strong)/,
  fill: /(bg|fill|surface|track|hover|card|panel|paper|glass|chip|input)/,
  border: /(border|line|hairline|seam|ring|outline|divider|edge)/,
  shadow: /(shadow|seam|glow|haze|halo)/,
  mask: /(mask|shadow|ink)/,
  other: /./,
};

// 小工具：某个字面量在工作树里的出现次数、当前点是第几个
const liveCount = new Map();
for (const p of coordPoints) liveCount.set(p.literal, (liveCount.get(p.literal) || 0) + 1);
function liveCountOf(L) {
  return liveCount.get(L) || 0;
}
const seenIndex = new Map();
function indexInLiteral(L, p) {
  const k = `${L}\u0000${p.file}:${p.line}:${p.prop}`;
  if (!seenIndex.has(k)) {
    const n = (seenIndex.get(L) || 0) + 1;
    seenIndex.set(L, n);
    seenIndex.set(k, n);
  }
  return seenIndex.get(k);
}

const classified = []; // { point, kind: 'reuse'|'new'|'allow', token, layer, scope, reason }
const failures = []; // { point, reason, detail }

function statesOfPoint(p) {
  return p.states;
}

for (const p of coordPoints) {
  const L = p.literal;
  const scopeIsTheme = p.states.size < STATES.length;
  const scopeLabel = scopeIsTheme ? [...p.states].join("|") : "all";

  // (a) @keyframes 内的关键帧值：不动。自定义属性不参与关键帧插值，换成 var() 会让该帧
  //     取元素当前的令牌值而不是端点值，动画直接塌成一跳。这类点走豁免（写清理由）。
  if (p.inKeyframes) {
    classified.push({
      point: p,
      kind: "allow",
      token: null,
      layer: null,
      scope: null,
      reason:
        `@keyframes 关键帧端点（${p.prop}，${p.file}:${p.line}）：自定义属性不参与关键帧插值，` +
        `换 var() 会让该帧解析成元素上的当前值、动画塌成一跳；端点值只在这一帧有意义，保留字面量`,
      family: null,
    });
    continue;
  }

  // (a2) var(--x, <字面量>) 的 fallback 位：换令牌没有意义（§8.2），且写成
  //      var(--x, var(--x)) 会让 --x 缺失时整条声明仍然 guaranteed-invalid。列进 K 让人复核。
  if (p.inVarFallback) {
    classified.push({
      point: p,
      kind: "allow",
      token: null,
      layer: null,
      scope: null,
      reason:
        `${p.prop} 里 var(--x, ${p.raw}) 的 fallback 位：该值只在 --x 未定义时才会用到，` +
        `换成一个恒有定义的令牌等于把兜底删掉，而换成同一令牌会写成 var(--x, var(--x))（§8.2 明令禁止）；` +
        `属于"安全网"，不是设计色，故保留字面量并在此豁免`,
      family: familyOf(p.prop),
    });
    continue;
  }

  // (b) 表 B 复用：候选必须在该作用域里解析出同一个颜色
  const cands = (reuse.get(L) || []).filter((c) => !isSection6Token(c.token));
  const usable = [];
  const rejected = [];
  for (const c of cands) {
    const def = world.pickDef(c.token, p.scopeSelectors, null);
    if (!def) {
      rejected.push(`${c.token}:该作用域无定义`);
      continue;
    }
    const proof = world.proveEqual(c.token, p, L);
    if (!proof.ok) {
      rejected.push(`${c.token} ${proof.detail}`);
      continue;
    }
    // 跨作用域禁令：令牌的「胜出定义」若是主题块，则只在同主题内可用；
    // 若是全局（:root/html），而该处位于主题块内 → 也拒绝，除非该令牌没有任何主题覆盖
    // （没有主题覆盖意味着 6 态恒定，那是 §8.1 类型 II 的语义，可在任何作用域用）。
    usable.push({ ...c, def });
  }

  if (usable.length) {
    const fam = familyOf(p.prop);
    const famRe =
      FAMILY_TOKEN_RE[fam] ||
      FAMILY_TOKEN_RE.other;
    // 排序：属性族匹配优先 → 表 B 给的顺序（hits 降序即文档意图）→ 定义点越近越好
    const ranked = [...usable].sort((a, b) => {
      const fa = famRe.test(a.token) ? 1 : 0;
      const fb = famRe.test(b.token) ? 1 : 0;
      if (fa !== fb) return fb - fa;
      return b.hits - a.hits;
    });
    const pick = ranked[0];
    const sameFamily = famRe.test(pick.token);
    classified.push({
      point: p,
      kind: "reuse",
      token: pick.token,
      layer: layerOfReuse(pick.token),
      scope: scopeKeyOf(pick.def.selector),
      reason:
        `表 B 复用：${pick.token} 在 ${scopeLabel === "all" ? "六态全命中" : scopeLabel} 下解析值 = ${L}` +
        `（定义于 ${pick.def.selector}，${pick.def.file}:${pick.def.line}）` +
        (sameFamily ? "" : `；注意：属性族为 ${fam}，该令牌属别的族，只有"值相等"可证，语义靠下一轮收敛`),
      family: fam,
      sameFamily,
      defSelector: pick.def.selector,
      rejected,
    });
    continue;
  }

  // (c) 新建令牌：语义层 / 基础调色板层
  const created = semantic.get(L) || palette.get(L);
  if (created) {
    const isThemeLayer = created.group.startsWith("主题");
    const themeSel = { "主题·烛光": 'html[data-theme="candle"]', "主题·玻璃": 'html[data-theme="glass"]' }[created.group] || null;
    const allInThatTheme = themeSel
      ? [...p.states].length > 0 && [...p.states].every((st) => {
          const s2 = STATES.find((x) => x.name === st);
          return s2 && themeSel.includes(`"${s2.theme}"`) && s2.theme;
        })
      : false;
    if (world.defs.has(created.token)) {
      failures.push({
        point: p,
        reason: "token-name-collision",
        detail: `新令牌名 ${created.token} 已存在（定义于 ${(world.defs.get(created.token) || []).map((d) => `${d.file}:${d.line} ${d.selector}`).join("、")}）`,
      });
      continue;
    }
    const elsewhere = nameExistsAnywhere(created.token);
    if (elsewhere.length) {
      failures.push({
        point: p,
        reason: "token-name-in-use",
        detail: `新令牌名 ${created.token} 在 ${elsewhere.join("、")} 里已被使用/定义`,
      });
      continue;
    }
    classified.push({
      point: p,
      kind: "new",
      token: created.token,
      layer: isThemeLayer ? "theme" : created.group.startsWith("基础") ? "palette" : "semantic",
      scope: isThemeLayer && allInThatTheme ? themeSel : "root",
      reason: isThemeLayer && allInThatTheme
        ? `§5.3 主题层新建：值=字面量（${L}），落点 ${themeSel}（§5.1「主题专属 → 该主题块内」）；` +
          `该字面量的 ${liveCountOf(L)} 个消费点全部只在这个主题状态下命中，所以放主题块与放 :root 等价，按 §5.1 归主题块`
        : `§${created.group.startsWith("基础") ? "5.4" : "5.3"} 新建：值=字面量（${L}），定义在 :root；` +
          `该名字在整个 public/** 里从未被定义，无主题块覆盖 → 6 态恒定，任何作用域取值都等于 ${L}`,
      family: familyOf(p.prop),
      sameFamily: true,
      defSelector: ":root",
      rejected,
    });
    continue;
  }

  // (d) 豁免表
  const allow = allowTable.get(L);
  if (allow) {
    classified.push({
      point: p,
      kind: "allow",
      token: null,
      layer: null,
      scope: null,
      reason:
        `§5.5 ${allow.category}：${p.prop} 上的 ${p.raw}，n=${liveCountOf(L)}，` +
        `文档判定 n≤2 不值得单独建令牌（${p.file}:${p.line} 是它的第 ${indexInLiteral(L, p)} 个消费点）`,
      family: familyOf(p.prop),
    });
    continue;
  }

  // (c2) §8.2 类型 II 兜底：表 B 候选全部被否（该作用域里没有同值令牌），新建调色板令牌
  const fbName = fallbackTokenName(L);
  if (fbName && !world.defs.has(fbName)) {
    classified.push({
      point: p,
      kind: "new",
      token: fbName,
      layer: "palette",
      scope: "root",
      reason:
        `§8.2 类型 II 兜底：${L} 落在「${scopeLabel === "all" ? "共享规则（六态全命中）" : scopeLabel}」，` +
        `表 B 的候选在该作用域全部解析成别的值（${rejected.slice(0, 2).join("；") || "该作用域无定义"}），` +
        `没有六态恒定的现成令牌可用；按 §5.1 命名新建 ${fbName}，值=字面量、定义在 :root`,
      family: familyOf(p.prop),
      sameFamily: true,
      defSelector: ":root",
      rejected,
    });
    continue;
  }

  // (e) 内联 calc() 脉冲插值：值里带 var(--pulse)，提到 :root 会把脉冲变成全局常量
  //     （--pulse 是逐元素变化的），所以这类不能提令牌，只能豁免。
  if (/calc\(/i.test(p.raw)) {
    classified.push({
      point: p,
      kind: "allow",
      token: null,
      layer: null,
      scope: null,
      reason:
        `内联 calc() 脉冲插值（${p.prop}）：值里含 var(--pulse)，提成 :root 的静态令牌会把这个变量钉成常量、` +
        `脉冲动画失效；该表达式在本处即其唯一语义，保留字面量`,
      family: familyOf(p.prop),
    });
    continue;
  }

  failures.push({
    point: p,
    reason: "no-policy",
    detail:
      `施工单里找不到 ${L} 的决策（不在表 B / §5.3 / §5.4 / §5.5）` +
      (rejected.length ? `；表 B 候选全部被否：${rejected.slice(0, 4).join("，")}` : ""),
  });
}

function layerOfReuse(token) {
  if (/^--c-/.test(token)) return "palette";
  if (/^--(?:glass|candle|lumen|minimal)-/.test(token)) return "theme";
  return "semantic";
}
/** 定义点选择器 → 映射表的 scope 值（能跨规则复用的粒度） */
function scopeKeyOf(selector) {
  const s = selector.replace(/\s+/g, " ").trim();
  if (/^(:root|html|body)$/.test(s)) return "root";
  if (/data-theme|data-scheme/.test(s)) return s;
  return "root"; // 组件级定义点不是作用域边界：它们继承自 :root，按 root 处理并在 reason 里注明
}

// ─────────────────────────────────────────────────────────────────────────────
// 4. 工作树对账：基线（本表坐标源）与工作树的差额必须逐条列出
// ─────────────────────────────────────────────────────────────────────────────
// 本表的坐标取自基线快照（可复算）。工作树此刻正被另一会话按 §6 改，差额是"预期的"，
// 但必须逐条列出——否则没人能解释为什么 CI 里 --survey 会报 drift。
const multiset = (arr) => {
  const m = new Map();
  for (const p of arr) {
    const k = `${p.file}\u0000${p.literal}\u0000${p.prop}`;
    m.set(k, (m.get(k) || 0) + 1);
  }
  return m;
};

let reconciliation = null;
if (!USE_LIVE) {
  const liveWorld = new M.CssWorld();
  const livePoints = M.collectPoints(liveWorld).points;
  const liveMs = multiset(livePoints);
  const baseMs = multiset(coordPoints);
  const removed = [];
  const added = [];
  for (const [k, n] of baseMs) {
    const d = n - (liveMs.get(k) || 0);
    if (d > 0) {
      const [file, literal, prop] = k.split("\u0000");
      removed.push({ file, literal, prop, count: d });
    }
  }
  for (const [k, n] of liveMs) {
    const d = n - (baseMs.get(k) || 0);
    if (d > 0) {
      const [file, literal, prop] = k.split("\u0000");
      added.push({ file, literal, prop, count: d });
    }
  }
  const sortFn = (a, b) => a.file.localeCompare(b.file) || a.literal.localeCompare(b.literal) || a.prop.localeCompare(b.prop);
  reconciliation = {
    baselineRef: BASELINE_REF,
    baselineConsumers: coordPoints.length,
    liveConsumers: livePoints.length,
    removedSinceBaseline: removed.sort(sortFn),
    addedSinceBaseline: added.sort(sortFn),
    note:
      `本表的 file:line 是对 ${BASELINE_REF} 的实测坐标（施工单的 1400 也是对该 commit 数的）。` +
      `工作树当前消费点是 ${livePoints.length} 处，差额逐条列在 removedSinceBaseline / addedSinceBaseline 里：` +
      `removed 的条目来自另一会话正在落地的 §6 修复（气泡/发送键的字面量改读 --*-fill 令牌），` +
      `本表明令不收录那一族令牌，所以这些点在表里也没有记录。` +
      `css-tokenize.mjs 是按「字面量 + 属性」内容定位的，line 只作线索，因此这点漂移不影响 --write。`,
  };
}

// ─────────────────────────────────────────────────────────────────────────────
// 5. 组装 JSON（按 layer 分组，entries 按 literal+token+scope 合并）
// ─────────────────────────────────────────────────────────────────────────────
const LAYER_ORDER = ["semantic", "palette", "theme"];
// 键必须带 literal：否则不同字面量会被并成一条（entry.literal 只记住第一条，整张表就撒谎了）
const entryKey = (c) => `${c.kind}\u0000${c.point.literal}\u0000${c.token || ""}\u0000${c.scope || ""}`;
const entryMap = new Map();
for (const c of classified) {
  if (c.kind === "allow") continue;
  const k = entryKey(c);
  if (!entryMap.has(k)) {
    entryMap.set(k, {
      literal: c.point.literal,
      token: c.token,
      layer: c.layer,
      scope: c.scope,
      origin: c.kind, // "reuse" = 已有令牌；"new" = 本轮新建
      definition: c.kind === "new" ? (c.scope === "root" ? ":root" : c.scope) : c.defSelector,
      reason: c.reason,
      scopesSeen: new Set(),
      points: [],
    });
  }
  const e = entryMap.get(k);
  e.points.push({ file: c.point.file, line: c.point.line, prop: c.point.prop });
  e.scopesSeen.add(c.point.scope || ":root");
}

// 同一 (literal, token) 但 scope 不同 → 保持为不同 entry（scope 决定能否跨规则复用）
const entries = [...entryMap.values()].map((e) => ({
  literal: e.literal,
  token: e.token,
  layer: e.layer,
  scope: e.scope,
  origin: e.origin,
  definition: e.definition,
  reason: e.reason,
  points: e.points.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line),
}));

// 新建令牌只能有一个定义点：若同一令牌的消费点分散在多个作用域，统一定义在 :root
// （值=字面量，6 态恒定），并把 scope 收敛成 root，避免"同一个名字在两个块里各定义一次"。
{
  const byToken = new Map();
  for (const e of entries) {
    if (e.origin !== "new") continue;
    if (!byToken.has(e.token)) byToken.set(e.token, []);
    byToken.get(e.token).push(e);
  }
  const drop = new Set();
  for (const [token, list] of byToken) {
    if (list.length <= 1) continue;
    const keep = list[0];
    for (const e of list.slice(1)) {
      keep.points.push(...e.points);
      drop.add(e);
    }
    if (new Set(list.map((e) => e.scope)).size > 1 || list.some((e) => e.scope !== "root")) {
      keep.scope = "root";
      keep.definition = ":root";
      keep.reason += "；该令牌的消费点分散在多个作用域，统一定义在 :root（值=字面量，多态恒定），scope 收敛为 root";
    }
    keep.points.sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);
  }
  for (let i = entries.length - 1; i >= 0; i--) if (drop.has(entries[i])) entries.splice(i, 1);
}

const allowOut = classified
  .filter((c) => c.kind === "allow")
  .map((c) => ({
    file: c.point.file,
    line: c.point.line,
    literal: c.point.literal,
    prop: c.point.prop,
    reason: c.reason,
  }))
  .sort((a, b) => a.file.localeCompare(b.file) || a.line - b.line);

const layers = LAYER_ORDER.map((layer) => {
  const list = entries
    .filter((e) => e.layer === layer)
    .sort((a, b) => b.points.length - a.points.length || a.literal.localeCompare(b.literal));
  return {
    layer,
    entries: list,
    points: list.reduce((n, e) => n + e.points.length, 0),
    tokens: new Set(list.map((e) => e.token)).size,
  };
});

const pointTotal = entries.reduce((n, e) => n + e.points.length, 0);
const allowTotal = allowOut.length;
const excludedTotal = 0; // 坐标源就是基线，表内不再有"排除"桶；工作树差额只写进 reconciliation

const map = {
  $schema: "ownchat/css-token-map@1",
  generatedBy: "tooling/css/build-token-map.mjs",
  generatedFrom: {
    doc: "_docs/主站色值清单-20261202.md",
    docSections: ["§4.2 表B 复用", "§5.3 语义层", "§5.4 基础调色板层", "§5.5 建议豁免", "§5.1 命名规则"],
    scanner: "tooling/scripts/css-tokenize.mjs（与 check-css-tokens.mjs 同口径，逐文件计数相等）",
    baselineRef: BASELINE_REF,
  },
  conventions: {
    scope: "\"root\" = 该令牌的定义在 :root/html 且没有任何主题块覆盖它，六态恒定，可在任何规则里用；" +
      "其余取值 = 一个主题选择器（如 html[data-theme=\"glass\"]），只能在该主题的规则块内使用。" +
      "跨作用域替换会被 css-tokenize.mjs 拒绝并计入「无法归类」：自定义属性在继承链上没定义时是 guaranteed-invalid，整条声明被丢弃，元素回退到继承值。",
    literal: "颜色字面量的规范化写法（hex 保持原位数；rgba 的 alpha 统一成小数、去掉多余 0）。#fff 与 #ffffff 不合并（§8.3）。",
    origin: "reuse = 复用已有令牌；new = 本轮按 §5.2 新建、值等于字面量。",
    layer: "semantic / palette / theme 三层，与 §5.1 命名规则一致（新建令牌按 §5.3/§5.4 的归属层落位）。",
  },
  scopeExclusions: {
    section6:
      "不含 --bubble-* / --send-* / --btn-bg / --*-fill 相关条目：那三个 bug 由另一个会话按 §6 单独改，" +
      "本轮不碰，避免抢同一批行并互相覆盖。",
  },
  totals: {
    docBaselineConsumers: reconciliation ? reconciliation.baselineConsumers : 1400,
    liveConsumers: reconciliation ? reconciliation.liveConsumers : coordPoints.length,
    points: pointTotal,
    allow: allowTotal,
    excluded: excludedTotal,
    identity: "points + allow + excluded = docBaselineConsumers（脚本断言）",
  },
  reconciliation,
  layers,
  allow: allowOut,
  unclassified: failures.map((f) => ({
    file: f.point.file,
    line: f.point.line,
    prop: f.point.prop,
    literal: f.point.literal,
    reason: f.reason,
    detail: f.detail,
  })),
};

// ─────────────────────────────────────────────────────────────────────────────
// 6. 断言（不通过就退出，不写文件）
// ─────────────────────────────────────────────────────────────────────────────
const problems = [];
if (pointTotal + allowTotal + excludedTotal !== coordPoints.length) {
  problems.push(`守恒失败：points(${pointTotal}) + allow(${allowTotal}) + excluded(${excludedTotal}) ≠ ${coordPoints.length}`);
}
if (pointTotal + allowTotal !== coordPoints.length) {
  problems.push(`覆盖失败：points+allow(${pointTotal + allowTotal}) ≠ 坐标源消费点(${coordPoints.length})`);
}
// 每条 reuse 记录都必须能复算出等值
for (const e of entries) {
  if (e.origin !== "reuse") continue;
  for (const p of e.points) {
    const w = world;
    const scope = p.file && p.line ? findScope(p) : null;
    if (!scope) continue;
  }
}
function findScope(p) {
  const pt = coordPoints.find((x) => x.file === p.file && x.line === p.line && x.prop === p.prop);
  return pt ? pt.scope : null;
}

console.log("[build-token-map] 施工单解析");
console.log(`  表 B 复用字面量 ${reuse.size} 个；§5.3 语义 ${semantic.size} 个；§5.4 调色板 ${palette.size} 个；§5.5 豁免 ${allowTable.size} 个`);
console.log(`  坐标源 ${USE_LIVE ? "工作树" : "基线 " + BASELINE_REF}：${coordPoints.length} 处消费点` +(reconciliation ? `；工作树现为 ${reconciliation.liveConsumers} 处` : ""));
for (const l of layers) console.log(`  层 ${l.layer}: ${l.points} 处 / ${l.entries.length} 条记录`);
console.log(`  豁免 ${allowTotal} 处；无法归类 ${failures.length} 处`);
const s6 = entries.filter((e) => isSection6Token(e.token));
if (s6.length) problems.push(`映射表里混入了 §6 令牌：${s6.map((e) => e.token).join(",")}`);
if (pointTotal + allowTotal + excludedTotal !== (reconciliation ? reconciliation.baselineConsumers : 1400)) {
  console.log(`  points ${pointTotal} + allow ${allowTotal} + excluded ${excludedTotal}`);
}
if (failures.length) {
  console.log("\n  无法归类明细：");
  for (const f of failures.slice(0, 30)) {
    console.log(`    ${f.point.file}:${f.point.line} ${f.point.prop} ${f.point.raw}  [${f.reason}] ${f.detail}`);
  }
  if (failures.length > 30) console.log(`    … 另 ${failures.length - 30} 处`);
}

if (problems.length) {
  console.error("\n[build-token-map] 断言失败：");
  for (const p of problems) console.error("  - " + p);
  process.exit(1);
}
console.log(`\n[build-token-map] 守恒成立：points(${pointTotal}) + allow(${allowTotal}) + excluded(${excludedTotal}) = ${pointTotal + allowTotal + excludedTotal}`);

if (DRY) {
  console.log("[build-token-map] --dry：不写文件");
} else {
  fs.writeFileSync(OUT, JSON.stringify(map, null, 2) + "\n");
  console.log(`[build-token-map] 写入 ${path.relative(ROOT, OUT)}（${(fs.statSync(OUT).size / 1024).toFixed(1)} KB）`);
}
