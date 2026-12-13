# tooling/css — S3 令牌化的机器执行底座

两份产物，一份是**施工依据**（映射表），一份是**施工工具**（改写器）。施工单本体在
`_docs/主站色值清单-20261202.md`，这里只放能被机器执行的部分。

| 文件 | 作用 | 谁写 |
|---|---|---|
| `token-map.json` | 1400 个消费点 → 令牌 / 豁免的逐点决策（含理由、作用域） | `build-token-map.mjs` 生成，**进仓库** |
| `build-token-map.mjs` | 从施工单的 4 张表 + CSS 实测坐标生成映射表 | 人 |
| `../scripts/css-tokenize.mjs` | 按映射表 `--survey / --write / --check` | 人 |

## 生成与使用

```bash
# 重新生成映射表（默认以基线 commit f5270f49 为坐标源，可复算）
node tooling/css/build-token-map.mjs            # 写 token-map.json
node tooling/css/build-token-map.mjs --dry      # 只打印统计
node tooling/css/build-token-map.mjs --live     # 用工作树当坐标源（调试用）

# 干跑 / 执行 / CI
node tooling/scripts/css-tokenize.mjs --survey          # 默认模式，只报告
node tooling/scripts/css-tokenize.mjs --survey --verbose
node tooling/scripts/css-tokenize.mjs --write
node tooling/scripts/css-tokenize.mjs --check
node tooling/scripts/css-tokenize.mjs --survey --root /tmp/sandbox-public   # 沙箱副本
```

`--write` 会顺手跑 `check-css-versions.mjs --write` 刷新 `?v=`；**只在改真 `public/` 时**这么做，
`--root` 指向沙箱时不会碰仓库里的 `index.html`。

## `--write` 一次写盘做两件事：消费点替换 + 令牌定义

只写消费点、不写定义是**必坏**的：`var(--x)` 指向不存在的 `--x` 是 guaranteed-invalid，
浏览器在计算值阶段丢掉整条声明，元素回退到继承值/初始值——而门禁只数字面量，照样全绿。
所以 `--write` 把映射表里 `origin: "new"` 的条目一起落盘，与替换在**同一个 `writeFileSync`** 里完成：

| `definition` | 落点 |
|---|---|
| `:root` | `public/styles.css` 里**已有的那个** `:root` 块末尾（不新建第二个 `:root`），块前加一行 `/* S3 palette: 值=字面量，新增令牌见 tooling/css/token-map.json */` |
| 主题选择器（`html[data-theme="candle"]` 等） | 选择器字符串**完全相同**的现有块末尾；找不到就在该主题块附近新建一个块（不丢到文件末尾） |

- 定义值 = 映射表里的 `literal`（`origin: "new"` 的含义就是「值等于这个字面量」）；
- 顺序 = 映射表 `layers[].entries[]` 顺序，两次运行产出的字节完全一致；
- 只定义**本次真的被 `var()` 引用**且**文件里还没有**的名字：第二遍运行自然是 0 处改动（幂等），
  也不会留下没人用的死令牌；`origin: "reuse"` 的令牌一律不重定义（重定义会覆盖主题值）；
- 行数约定：替换与豁免注释一共 0 行变化，`styles.css` 唯一的增量来自定义块本身（本轮 +97 行），
  工具会断言 `after = before + 定义块行数`。

## 解析性自检（治本的一条）

`--write` 与 `--check` 收尾都会扫描 6 个目标文件里的**每一条** `var(--x)`：`--x` 必须在
「本文件 + 其余目标文件 + `themes/lumen/tokens.css`」里有声明，或者带**非空 fallback**
（那样声明不会整条被丢弃）。否则打印 `file:line var(--x)` 并非零退出。

| 白名单 | 内容 | 为什么 |
|---|---|---|
| `RUNTIME_TOKENS` | `--pulse` / `--chat-font-size` / `--panel-w` / `--panel-actual` / `--kb` | 由 JS `style.setProperty()` 写在 `<html>` 上（`index.html:74`、`services/ui/theme.js:564`），CSS 里本来就没有声明 |
| `KNOWN_UNDEFINED` | `--ac` | 既有缺陷，非本轮引入：它只在 tools 页的 `shared/core/theme.css` 里定义，主站没有；报出来但不判失败，否则门禁在动手之前就是红的 |

这条自检覆盖的正是老门禁的盲区：**「还剩几个字面量」为 0，不等于页面没坏**。

## 映射表结构

```jsonc
{
  "layers": [                       // 按 §5.1 的三层分组：semantic / palette / theme
    { "layer": "semantic",
      "entries": [{
        "literal": "#37352f",       // 规范化字面量（#fff 与 #ffffff 不合并，见 §8.3）
        "token": "--ctl-fg-strong",
        "layer": "semantic",
        "scope": "html[data-scheme=\"light\"]:not([data-theme])",  // "root" 或具体主题选择器
        "origin": "reuse",          // reuse=已有令牌 / new=本轮按 §5.2 新建（值=字面量）
        "definition": "...",        // 令牌的落点（:root 或主题块）
        "reason": "...",            // 为什么这个字面量用这个令牌（含解析值证据）
        "points": [{ "file", "line", "prop" }]
      }] }
  ],
  "allow":  [{ "file", "line", "literal", "prop", "reason" }],
  "totals": { "points": 967, "allow": 433, "excluded": 0 },
  "reconciliation": { "baselineRef", "removedSinceBaseline", "addedSinceBaseline" },
  "unclassified": []
}
```

- **scope 就是"能不能跨规则复用"**：`root` = 令牌定义在 `:root`/`html` 且没有任何主题块覆盖它，
  六态恒定；其余取值是一个主题选择器，只能在该主题的规则块内使用。
- `line` 只是线索。改写器按「字面量 + 属性 + 最近行号」定位，行号漂了照样能改对；
  漂多少会在 `--survey` 里报出来。

## 守恒校验（脚本断言，不通过就非 0 退出）

```
points(967) + allow(433) + excluded(0) = 1400 = 施工单在 f5270f49 上实测的消费点数
```

`excluded` 恒为 0：坐标源就是基线，表内不设"排除"桶。工作树与基线的差额（§6 三个 bug
正在被另一个会话改掉的那 14 处）单独放在 `reconciliation.removedSinceBaseline` 里，
每条都能用 `git show f5270f49:public/styles.css` 复算。

## 等价性怎么证（这是整套东西唯一要紧的事）

对每个消费点做**三级比对**：`字面量 → 令牌 → 该令牌在这处元素的继承链上解析出的值`。

1. 令牌定义的解析器把全部 `--x: …` 声明建成 `name → [{value, selector, states, spec, order}]`；
   `states` 是这条声明能命中的主题状态（6 态：minimal-dark/light、glass、candle、lumen-light/dark）。
2. 对某处元素，先找「命中元素自己或最近祖先」的定义（同元素规则优先于继承），再退到
   `:root`/`html`/`body` 级定义；同级按特异性，平手按文件加载顺序（与 `index.html` 的 `<link>` 顺序一致）。
3. `var()` 递归展开（带环检测，自引用返回 guaranteed-invalid）。
4. **要求：该点参与的每一个状态下，解析出的颜色都与字面量逐字节相同**。少一个状态就可能换错值
   ——282 个颜色令牌里 0 个是跨主题恒定的。
5. 比较用 `canonColor()`：hex 保持位数（`#fff ≠ #ffffff`，§8.3 不合并），`rgba` 的 alpha 写法
   归一到同一个数（`.30` = `0.3`）。这个归一化**只用于判等，不用于生成输出**。

`--write` 在真正落盘前会对每一处再跑一次 2 个断言子集（reuse：六态逐点比对；new：名字未被占用），
不通过就跳过并打印原因——宁可少改一处，也不静默改错。落盘后再跑一遍「解析性自检」（见上），
并且 95 个新建令牌可以逐个用 `CssWorld.resolveToken(name, [":root"], 状态)` 复查：
`:root` 型的 94 个在 6 态下都解析出原字面量；`--candle-line` 是主题层令牌，只在 candle 态有值，
它的 10 个消费点全部位于 `html[data-theme="candle"] …` 规则内。

## 豁免（`token-allow`）的 4 类：行内只写短理由

`token-map.json` 的 `reason` 是审计底账（写清 n、出现位置、为什么），**行内注释只留 ≤60 字的
同一句话**，同一类豁免逐字相同——424 条决策落成 376 行注释（同一行多个豁免字面量共用一句），
最长的那个 30 字：

| 类别 | 处数 | 行内理由 | 为什么不建令牌 |
|---|---:|---|---|
| §5.5 单点/一次性值（n≤2） | 292 | `一次性值（n≤2），审计理由见 token-map.json` | 文档已判定不值得占一个槽位，理由带 n 和出现位置 |
| `var(--x, <字面量>)` 的 fallback 位 | 127 | `var() fallback 位，兜底不是设计色` | 只在 `--x` 未定义时生效，换成令牌等于删掉兜底；换成同一令牌会写成 `var(--x, var(--x))`（§8.2） |
| 内联 `calc()` 脉冲插值 | 8 | `calc() 脉冲插值，提令牌会把脉冲钉成常量` | 值里带 `var(--pulse)`，提到 `:root` 会把脉冲钉成常量 |
| `@keyframes` 帧内端点 | 6 | `@keyframes 帧内端点，var() 不参与插值` | 自定义属性不参与关键帧插值，换 `var()` 会让该帧取元素当前值、动画塌成一跳 |

行内理由由 `shortAllowReason()` 从消费点（是否落在 `var()` fallback、是否在 `@keyframes`）与
`reason` 文本分类得出；想改措辞就改 `ALLOW_SHORT` 一处。重复运行会把上一版留下的长注释就地缩成短句。

**注释落点 = 字面量所在的物理行行尾**（`prop:` 之后、值之前一律不许插）。这一条是被门禁逼出来的：
`check-css-tokens.mjs` 逐物理行判 `/\*\s*token-allow\s*:/`，跨行声明的值写在后续行时，
注释若只压在声明首行，那些值所在行照样被计成消费点——于是出现「本工具 0、门禁 28」的自相矛盾。
现在两边同口径：注释按字面量所在行落、`collectPoints()` 也按字面量所在行判豁免；
本轮 `styles.css:1143` 那类跨行 `box-shadow`／`radial-gradient` 每一行含字面量的行都各带一句。
同时工具会清掉「本行已无色值」的错位注释（只删这种空行注释，绝不删真正压住字面量的那句）。
