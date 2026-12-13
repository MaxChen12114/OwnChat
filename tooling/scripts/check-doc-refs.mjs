#!/usr/bin/env node
// tooling/scripts/check-doc-refs.mjs — 文档里指向的文件必须真的存在
// ─────────────────────────────────────────────────────────────
// 为什么需要它：
//   文档随迭代失效时不会报错，只会在下一次有人按图索骥时白跑一趟——AI 尤其吃亏：
//   它会把死路径当事实去推理，或在"文件不见了"上反复确认，白烧 token。
//   实测 2026-11-15 一次扫描抓到 9 处（已删除的 presets JSON、搬走后的 shared/*.js、
//   工作区级证据目录被写成仓内相对路径、以及一条"不建 INDEX.md"被引号包成了文件引用）。
//
//   与 check-doc-pointers.mjs 的分工：
//     · doc-pointers 管「代码/文档 → 过程档（_docs 章节号）」的方向；
//     · 本文件管「文档 → 仓库里真实存在的文件」的方向。
//   两条互补，别合并：前者防的是过程档随修订漂移，后者防的是文件搬家后没人改引用。
//
// 判据：
//   扫固定文档集（根规范 + docs/**.md + .agents/notes/**.md），取反引号里的带扩展名路径。
//   以下不算引用、直接跳过：URL、绝对路径（/ 开头，属于站点路径而非仓库文件）、
//   含占位符（< > * … §）、以及代码围栏 ``` 内的示例。
//   解析顺序：原样 → 相对本文档目录 → 相对 repo 根 → 相对工作区（../）→ 全仓同名文件。
//   全都找不到才判红——同名白名单是为了容忍文档只写裸文件名（如 `app.js`）的既有写法。
//
// 用法：node tooling/scripts/check-doc-refs.mjs   → 干净 exit 0；有死引用逐条打印后 exit 1。
// 依赖：零外部依赖。
//
// 门禁状态（2026-12-02 实测）：判据有效（文档 → 仓库文件，补的是 doc-pointers 的反方向），
// 但当天跑是红的 —— 6 处死引用：
//   AGENTS.md:48 `src/prompts/layers/assemble.js`、:52 `public/shared/media/tts.js`、:86 `rp.js`
//   README.md:101 `src/prompts/layers/assemble.js`
//   docs/agent-cap/README.md:16 `public/shared/agent/agent-trace.js`
//   docs/ui-audit-20261111.md `styles-2.css`（.css 已不存在，:10 与 :197 两处引用）
// **故意还没登记进 run-regression.mjs**：红着登记等于给 gate 加一条常红项，下一步就是有人把它注释掉。
// 先修完上面 6 处引用（AGENTS.md 当时有他人未提交改动，不在本轮卫生刀范围），跑绿后再登记。
import { readdirSync, readFileSync, existsSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, '../..');
const WORKSPACE = path.resolve(ROOT, '..');

const ROOT_DOCS = ['AGENTS.md', 'README.md', 'CONTRIBUTING.md', 'SAFETY.md', 'SECURITY.md', 'BRAND_GUIDELINES.md'];
const DOC_DIRS = ['docs', '.agents/notes'];

/** 文档里会被当成「文件引用」的扩展名；其余（如 .md 之外的字符串、命令）不看。 */
const REF_RE = /`([A-Za-z0-9_./-]+\.(?:md|ts|js|mjs|cjs|json|html|css))`/g;

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return out;
  }
  for (const e of entries) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith('.md')) out.push(p);
  }
  return out;
}

const docFiles = ROOT_DOCS.map((f) => path.join(ROOT, f)).filter((f) => existsSync(f));
for (const d of DOC_DIRS) walk(path.join(ROOT, d), docFiles);

/** 全仓（含工作区一层）同名文件表：容忍只写裸文件名的既有写法。 */
const byBase = new Map();
(function collect(dir, depth) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch (e) {
    return;
  }
  for (const e of entries) {
    // 生成/缓存目录不进同名表：`.wrangler` 里每个 dev 会话都有一份 worker.js，
    // 它会让 `src/worker.js` 这种死引用在本地判绿、在干净检出的 CI 判红（2026-12-08 实测）。
    if (e.name === '.git' || e.name === 'node_modules' || e.name === 'dist' || e.name === '.wrangler' || e.name === 'build') continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (depth > 0) collect(p, depth - 1);
      continue;
    }
    if (!byBase.has(e.name)) byBase.set(e.name, []);
    byBase.get(e.name).push(p);
  }
})(ROOT, 6);
(function collectWorkspace() {
  let entries;
  try {
    entries = readdirSync(WORKSPACE, { withFileTypes: true });
  } catch (e) {
    return;
  }
  for (const e of entries) {
    if (!e.isFile()) continue;
    if (!byBase.has(e.name)) byBase.set(e.name, []);
    byBase.get(e.name).push(path.join(WORKSPACE, e.name));
  }
})();

/** Strip fenced code blocks: examples inside them are illustrations, not references. */
function stripFences(text) {
  const lines = text.split(/\r?\n/);
  const kept = [];
  let inFence = false;
  for (const line of lines) {
    if (/^\s*```/.test(line)) {
      inFence = !inFence;
      kept.push('');
      continue;
    }
    kept.push(inFence ? '' : line);
  }
  return kept.join('\n');
}

function resolves(ref, docPath) {
  if (/^(?:https?:|\/)/.test(ref)) return true; // URL / 站点路径，不是仓库文件引用
  if (/[<>*…§\s]/.test(ref)) return true; // 占位符或示例
  const candidates = [ref, path.resolve(path.dirname(docPath), ref), path.resolve(ROOT, ref), path.resolve(WORKSPACE, ref)];
  for (const c of candidates) {
    try {
      if (statSync(c).isFile()) return true;
    } catch (e) {
      // 不存在就是没命中，继续试下一个候选
    }
  }
  return (byBase.get(path.basename(ref)) || []).length > 0;
}

const bad = [];
for (const docPath of docFiles) {
  const rel = path.relative(ROOT, docPath).split(path.sep).join('/');
  const text = stripFences(readFileSync(docPath, 'utf8'));
  for (const m of text.matchAll(REF_RE)) {
    if (!resolves(m[1], docPath)) bad.push(`${rel} → ${m[1]}`);
  }
}

if (bad.length) {
  console.error('[check-doc-refs] 文档引用了不存在的文件，按图索骥会白跑：');
  for (const b of [...new Set(bad)]) console.error('  ✗ ' + b);
  console.error(`  共 ${new Set(bad).size} 处。改成真实路径，或写成不带反引号的描述。`);
  process.exit(1);
}
console.log(`[check-doc-refs] ${docFiles.length} 份文档，引用均指向真实文件 ✓`);
