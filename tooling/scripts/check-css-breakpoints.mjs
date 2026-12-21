#!/usr/bin/env node
// 主站响应式断点门禁（纯 Node、零依赖）
//
// 目的：断点阈值**不做收敛、不改数值**，只做两件事 —— 把现有体系固化成契约，
// 再让机器守住它。三查：
//   1) 闭集校验：宽度阈值必须属于 TIERS；集合外的值要么进 WHITELIST（带具体理由），
//      要么报红。白名单条目失效（那行不再有该阈值）报「白名单过期」。
//   2) 互补性校验：max-width: N 与 min-width: N+1 是互补对（无缝衔接）。出现
//      min-width: N（1px 重叠）或 min-width: N+2（1px 缝隙）都报红。
//   3) 同文件区间自检：同一文件里两条规则的区间贴在一起（|min - max| ≤ 1：1px 重叠 /
//      1px 缝隙）才是笔误信号，报红；跨度更大的 max/min 共存是设计（不同组件意图），不报。
//
// 为什么断点不能做成 CSS 变量：var() 在 @media 前置条件里无效（Media Queries
// Level 4 的 <media-feature> 只接受字面量），所以阈值只能是字面量。契约靠本文件
// 的 TIERS 常量 + 文档 + 这道门禁守，不靠 token。
//
// 用法：
//   node tooling/scripts/check-css-breakpoints.mjs            常态校验，退出码 0/1
//   node tooling/scripts/check-css-breakpoints.mjs --report   只统计不判红（退出码恒 0）
//   node tooling/scripts/check-css-breakpoints.mjs --explain  打印规则来源 + 每条阈值的出处

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
// 默认扫本仓；CSS_BREAKPOINTS_ROOT 只给反例自测用（对着一份临时副本跑，不碰真实样式）。
const ROOT = process.env.CSS_BREAKPOINTS_ROOT
  ? path.resolve(process.env.CSS_BREAKPOINTS_ROOT)
  : path.resolve(HERE, '..', '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const TAG = '[check-css-breakpoints]';

// ── 契约 ──────────────────────────────────────────────────────────────────────
// 档位闭集。640 手机 / 720 窄手机横屏（设置面板换布局）/ 768 平板竖屏 / 1024 桌面。
// 641 / 721 是 640 / 720 的互补对下端（min-width: N+1），不是独立档位。
const TIERS = [640, 641, 720, 721, 768, 1023, 1024];

// 文档声明的互补对。代码里若连一端都没了，说明契约被改动了，必须显式承认
// （改 TIERS/EXPECTED_PAIRS 并同步文档），所以这里判红而不是默默放行。
const EXPECTED_PAIRS = [
  [640, 641],
  [720, 721],
  [1023, 1024],
];

// 扫描范围与外因排除：public/tools/ 是独立工具页子树（和 check-css-orphans 的
// 排除口径一致），不属于主站 S5，它的 600/760/1000 不纳入档位契约。
const EXCLUDED_DIRS = [
  {
    prefix: 'public/tools/',
    reason: '独立工具页子树（不属于主站 S5；check-css-orphans 同样排除 tools/）',
  },
];

// 组件局部例外。key = 文件 + 行 + 阈值，value = 具体理由。
// 只给「某个组件自己的一档微调」用，不上升为全局档位；条目失效即报过期。
const WHITELIST = [
  {
    file: 'public/styles.css',
    // 2026-12-13：设置卡与手机预布局合并后，480 档实际落在 1576。
    line: 1576,
    value: 480,
    reason: '.theme-options 主题卡片网格在 480 以下改单列；只服务设置面板里这一组网格，不上升为全局档位。',
  },
  {
    file: 'public/styles.css',
    // 2026-12-21：浮板主题输入条规则收口到 styles-panel.css 后，styles.css 净减 13 行，480 档实际落在 2361。
    line: 2361,
    value: 480,
    reason: '.cost-summary / .cost-row 成本明细表在 480 以下改为两列 + 元信息整行，属表格组件局部折行。',
  },
  {
    file: 'public/styles-legacy-inline.css',
    // 2026-12-12：桌面思考图标 20→22px 的注释/声明让该文件净增 2 行（405→407），白名单跟着走。
    line: 407,
    value: 560,
    reason: '#ownchatWelcome .ow-grid 欢迎卡网格在 560 以下改单列（卡片最小可读宽度所限），属组件局部微调。',
  },
];

// ── 参数 ──────────────────────────────────────────────────────────────────────
const argv = process.argv.slice(2);
const REPORT_ONLY = argv.includes('--report');
const EXPLAIN = argv.includes('--explain');
const unknown = argv.filter((a) => !['--report', '--explain'].includes(a));
if (unknown.length) {
  console.error(`${TAG} 未知参数: ${unknown.join(' ')}（可用: --report / --explain）`);
  process.exit(1);
}

// ── 扫描 ──────────────────────────────────────────────────────────────────────
function walkCss(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const abs = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (entry.name.startsWith('.')) continue;
      out.push(...walkCss(abs));
    } else if (entry.isFile() && entry.name.endsWith('.css')) {
      out.push(abs);
    }
  }
  return out;
}

const rel = (abs) => path.relative(ROOT, abs).split(path.sep).join('/');

// 把注释替换成等长空白（保留换行，行号不变），避免注释里的 @media 被当成真规则。
function blankComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, (m) => m.replace(/[^\n]/g, ' '));
}

function lineOf(text, index) {
  let line = 1;
  for (let i = 0; i < index; i += 1) if (text[i] === '\n') line += 1;
  return line;
}

// 取 @media 块的第一条选择器，用于报错定位。
function firstSelector(text, braceIndex) {
  let i = braceIndex + 1;
  const len = text.length;
  while (i < len && /\s/.test(text[i])) i += 1;
  if (text[i] === '}') return '(空块，块内无声明)';
  let out = '';
  while (i < len && !'{}\n'.includes(text[i])) {
    out += text[i];
    i += 1;
  }
  out = out.replace(/\s+/g, ' ').trim();
  return out || '(该块首行即声明)';
}

const excludedReport = [];
const files = walkCss(PUBLIC_DIR).filter((abs) => {
  const r = rel(abs);
  const hit = EXCLUDED_DIRS.find((d) => r.startsWith(d.prefix));
  if (hit) {
    if (!excludedReport.some((e) => e.prefix === hit.prefix)) {
      excludedReport.push({ prefix: hit.prefix, reason: hit.reason, files: [] });
    }
    excludedReport.find((e) => e.prefix === hit.prefix).files.push(r);
    return false;
  }
  return true;
});

const records = []; // 宽度阈值记录
const nonWidthMedia = []; // 非宽度轴 / 无阈值的 @media（只统计）
let mediaBlocks = 0;

for (const abs of files) {
  const raw = fs.readFileSync(abs, 'utf8');
  const text = blankComments(raw);
  const file = rel(abs);
  const re = /@media\b([^{};]*)\{/g;
  let m;
  while ((m = re.exec(text))) {
    const condRaw = m[1].replace(/\s+/g, ' ').trim();
    mediaBlocks += 1;
    const blockIndex = m.index + m[0].length - 1;
    const line = lineOf(text, m.index);
    const widthQueries = [...condRaw.matchAll(/(min|max)-width\s*:\s*([0-9.]+)\s*([a-z%]*)/g)];
    const heightQueries = [...condRaw.matchAll(/(min|max)-height\s*:\s*([0-9.]+)\s*([a-z%]*)/g)];
    if (!widthQueries.length) {
      nonWidthMedia.push({
        file,
        line,
        cond: condRaw,
        why: heightQueries.length ? '高度轴（max-height/min-height）' : '非尺寸条件',
      });
      continue;
    }
    for (const q of widthQueries) {
      const value = Number(q[2]);
      const unit = q[3] || 'px';
      records.push({
        file,
        line,
        kind: q[1], // max | min
        value,
        unit,
        composite: widthQueries.length > 1, // 同一块里既 min 又 max（区间查询）
        selector: firstSelector(text, blockIndex),
        cond: condRaw,
      });
    }
  }
}

// ── 判定 ──────────────────────────────────────────────────────────────────────
const errors = [];
const whitelistUsed = new Set();

// 1) 闭集校验
const outOfSet = [];
for (const r of records) {
  if (!Number.isInteger(r.value)) {
    errors.push(
      `${r.file}:${r.line}  ${r.kind}-width: ${r.value}${r.unit} —— 非整数值，无法纳入档位契约  [${r.selector}]`,
    );
    continue;
  }
  if (r.unit !== 'px') {
    errors.push(
      `${r.file}:${r.line}  ${r.kind}-width: ${r.value}${r.unit} —— 断点只允许 px 字面量（em/rem 会随字号漂移）  [${r.selector}]`,
    );
    continue;
  }
  if (TIERS.includes(r.value)) continue;
  const hit = WHITELIST.find(
    (w) => w.file === r.file && w.value === r.value && (w.line === r.line || w.line === undefined),
  );
  if (hit) {
    whitelistUsed.add(hit);
    outOfSet.push(r);
    continue;
  }
  outOfSet.push(r);
  errors.push(
    `${r.file}:${r.line}  ${r.kind}-width: ${r.value}px 不在档位闭集 {${TIERS.join(', ')}} 也没有白名单  [${r.selector}]`,
  );
}

// 2) 互补性校验（站点级：互补对允许跨文件，例如 640 在 styles.css、641 在 legacy）
const widthRecords = records.filter((r) => r.unit === 'px' && Number.isInteger(r.value));
const maxVals = new Set(widthRecords.filter((r) => r.kind === 'max').map((r) => r.value));
const minVals = new Set(widthRecords.filter((r) => r.kind === 'min').map((r) => r.value));
const minByValue = (v) => widthRecords.filter((r) => r.kind === 'min' && r.value === v);
const maxByValue = (v) => widthRecords.filter((r) => r.kind === 'max' && r.value === v);

const pairState = []; // {max, kind:'pair'|'overlap'|'gap'|'single', minVal}
const sortedMax = [...maxVals].sort((a, b) => a - b);
const reportedPairs = new Set();

// 站点里同一个阈值往往有多处 max 侧（640 有 9 处）。报错若只点第一处，读的人会以为
// 那一处才是元凶 —— 所以列全（超过 3 处就省略尾巴，只留总数）。
function whereAll(list) {
  const head = list.slice(0, 3).map((r) => `${r.file}:${r.line}`).join('、');
  return list.length > 3 ? `${head} 等 ${list.length} 处` : head;
}

for (const n of sortedMax) {
  if (minVals.has(n)) {
    const maxSide = maxByValue(n);
    const to = minByValue(n)[0];
    errors.push(
      `${to.file}:${to.line} min-width: ${n}px 与 ${whereAll(maxSide)} 的 max-width: ${n}px 在 ${n}px 处同时命中（1px 重叠）`,
    );
    pairState.push({ max: n, kind: 'overlap', minVal: n });
    reportedPairs.add(n);
    continue;
  }
  if (minVals.has(n + 1)) {
    pairState.push({ max: n, kind: 'pair', minVal: n + 1 });
    reportedPairs.add(n);
    continue;
  }
  if (minVals.has(n + 2) && !minVals.has(n + 1)) {
    const maxSide = maxByValue(n);
    const to = minByValue(n + 2)[0];
    errors.push(
      `${to.file}:${to.line} min-width: ${n + 2}px 与 ${whereAll(maxSide)} 的 max-width: ${n}px 之间漏了 ${n + 1}px 这一列（1px 缝隙）`,
    );
    pairState.push({ max: n, kind: 'gap', minVal: n + 2 });
    reportedPairs.add(n);
    continue;
  }
  pairState.push({ max: n, kind: 'single', minVal: null });
}

// 反向：只有 min-width 没有对应 max-width 的一端，也检查它是否被 max-2 漏掉（上面已覆盖，
// 这里只统计单向的 min 档，便于文档与报告对齐）。
const singleMins = [...minVals].filter((m) => !maxVals.has(m - 1)).sort((a, b) => a - b);

// 文档声明的互补对必须仍然成立（一端整体消失 = 契约被改动，需要显式承认）。
for (const [hi, lo] of EXPECTED_PAIRS) {
  const st = pairState.find((p) => p.max === hi);
  if (!st) {
    errors.push(`文档声明的互补对 ${hi}+${lo} 在代码里已找不到 max-width: ${hi}px —— 契约改了就同步改 TIERS / EXPECTED_PAIRS / CSS-GATES.md`);
  } else if (st.kind !== 'pair') {
    errors.push(`文档声明的互补对 ${hi}+${lo} 已不成立（当前: ${st.kind}，配对值是 ${st.minVal ?? '无'}）`);
  }
}

// 3) 同文件区间自检（同文件内 max N 与 min M 重叠 / 差 1px 缝隙）
const byFile = new Map();
for (const r of widthRecords) {
  if (!byFile.has(r.file)) byFile.set(r.file, []);
  byFile.get(r.file).push(r);
}
for (const [file, list] of byFile) {
  const maxes = list.filter((r) => r.kind === 'max' && !r.composite);
  const mins = list.filter((r) => r.kind === 'min' && !r.composite);
  for (const mx of maxes) {
    for (const mn of mins) {
      // 只有「两条规则的区间贴在一起」（|min - max| ≤ 1）才是笔误信号。
      // 跨度更大的 max/min 在同一个文件里共存是设计：例如 max-width: 768（平板档）
      // 与 min-width: 641（非手机档）本来就该在 700px 处同时生效。
      if (mn.value > mx.value + 1 || mn.value < mx.value - 1) continue;
      if (mn.value === mx.value) {
        // 与站点级检查是同一个问题（min N 对 max N），报过就不重复。
        if (!errors.some((e) => e.includes(`max-width: ${mx.value}px`) && e.includes('1px 重叠'))) {
          errors.push(
            `${file}:${mx.line} max-width: ${mx.value}px 与同文件 ${mn.line} min-width: ${mn.value}px 在 ${mx.value}px 处同时命中（1px 重叠）`,
          );
        }
      } else if (mn.value === mx.value - 1 && !errors.some((e) => e.includes(`max-width: ${mx.value}px`) && e.includes('重叠 2px'))) {
        errors.push(
          `${file}:${mx.line} max-width: ${mx.value}px 与同文件 ${mn.line} min-width: ${mn.value}px 重叠 2px（互补对应是 min-width: ${mx.value + 1}px）`,
        );
      }
    }
    // 同文件 1px 缝隙：max N 与 min N+2
    const gapMin = mins.find((mn) => mn.value === mx.value + 2);
    if (gapMin && !mins.some((mn) => mn.value === mx.value + 1)) {
      if (!errors.some((e) => e.includes(`max-width: ${mx.value}px`) && e.includes('1px 缝隙'))) {
        errors.push(
          `${file}:${mx.line} max-width: ${mx.value}px 与同文件 ${gapMin.line} min-width: ${gapMin.value}px 之间漏了 ${mx.value + 1}px（1px 缝隙）`,
        );
      }
    }
  }
}

// 4) 白名单过期 / 行号漂移检查
for (const w of WHITELIST) {
  if (whitelistUsed.has(w)) continue;
  const sameValue = widthRecords.filter((r) => r.file === w.file && r.value === w.value);
  if (sameValue.length) {
    // 阈值还在，只是行号被别处的编辑顶走了 —— 白名单已经护不住它，必须改正行号。
    errors.push(
      `白名单行号漂移: ${w.file}:${w.line} 的 ${w.value}px 阈值现在在 ${sameValue.map((r) => r.line).join(' / ')} 行 —— 请把 WHITELIST 的 line 改过去`,
    );
  } else {
    errors.push(
      `白名单过期: ${w.file}:${w.line ?? '*'} 已不再有 ${w.value}px 宽度阈值（该组件局部位已消失或改了值）—— 请删除该条目`,
    );
  }
}

// ── 输出 ──────────────────────────────────────────────────────────────────────
const byValue = new Map();
for (const r of widthRecords) {
  const k = `${r.value}`;
  if (!byValue.has(k)) byValue.set(k, { max: 0, min: 0 });
  byValue.get(k)[r.kind] += 1;
}
const usageLine = [...byValue.entries()]
  .sort((a, b) => Number(a[0]) - Number(b[0]))
  .map(([v, c]) => `${v}×${c.max + c.min}`)
  .join('  ');

const filesWithThresholds = new Set(widthRecords.map((r) => r.file));

if (EXPLAIN) {
  console.log(`${TAG} 规则来源`);
  console.log(`  档位闭集 TIERS = {${TIERS.join(', ')}}  （641/721 是 640/720 的互补对下端）`);
  console.log(`  白名单 WHITELIST = ${WHITELIST.length} 条（脚本内常量，每条带理由；失效即报过期）`);
  for (const d of EXCLUDED_DIRS) {
    const hit = excludedReport.find((e) => e.prefix === d.prefix);
    console.log(`  排除 ${d.prefix}*  ${d.reason}${hit ? `（跳过 ${hit.files.length} 个文件）` : ''}`);
  }
  console.log('');
  console.log(`${TAG} 逐条阈值出处`);
  for (const r of records.sort((a, b) => (a.file < b.file ? -1 : a.file > b.file ? 1 : a.line - b.line))) {
    const inSet = TIERS.includes(r.value) ? '闭集内' : '闭集外/白名单';
    console.log(`  ${r.file}:${r.line}  ${r.kind}-width: ${r.value}${r.unit}  [${inSet}]  ${r.selector}`);
  }
  console.log('');
}

console.log(
  `${TAG} 扫描 ${filesWithThresholds.size} 个文件，${mediaBlocks} 个 @media 块（含宽度阈值 ${widthRecords.length} 条）`,
);
console.log(`  档位使用: ${usageLine}`);
const outCount = outOfSet.length;
const outDetail = [...new Set(outOfSet.map((r) => r.value))]
  .sort((a, b) => a - b)
  .map((v) => `${v}×${outOfSet.filter((r) => r.value === v).length}`)
  .join(' / ');
const outWhitelisted = outOfSet.filter((r) =>
  WHITELIST.some((w) => w.file === r.file && w.value === r.value && (w.line === undefined || w.line === r.line)),
).length;
if (outCount === 0) {
  console.log(`  闭集外: 0 处`);
} else {
  console.log(
    `  闭集外: ${outCount} 处（${outDetail}）→ 白名单覆盖 ${outWhitelisted} 条${outWhitelisted === outCount ? '' : `，未覆盖 ${outCount - outWhitelisted} 条`}`,
  );
}
const pairLine = pairState
  .filter((p) => p.kind !== 'single')
  .map((p) => {
    if (p.kind === 'pair') return `${p.max}+${p.minVal} ✓`;
    if (p.kind === 'overlap') return `${p.max}+${p.minVal} ✗1px重叠`;
    return `${p.max}+${p.minVal} ✗1px缝隙`;
  })
  .join('  ');
console.log(`  互补对: ${pairLine || '（无）'}`);
const singleMax = pairState.filter((p) => p.kind === 'single').map((p) => p.max);
console.log(
  `  单向档: ${singleMax.length ? `max ${singleMax.join(' / ')}（无对应 min-width: N+1）` : '无'}${
    singleMins.length ? `；min ${singleMins.join(' / ')}（无对应 max-width: N-1）` : ''
  }`,
);
console.log(`  非宽度轴 @media: ${nonWidthMedia.length} 处（max-height / prefers-reduced-motion / hover 等，不在本门禁范围）`);

if (REPORT_ONLY) {
  console.log(`${TAG} report 模式：只统计不判红（退出码 0）`);
  process.exit(0);
}

if (errors.length) {
  console.error('');
  for (const e of errors) console.error(`  ✗ ${e}`);
  console.error(`\n${TAG} 失败：${errors.length} 项（断点契约见 tooling/scripts/CSS-GATES.md 第 5 节）`);
  process.exit(1);
}

console.log(`${TAG} 通过`);
process.exit(0);
