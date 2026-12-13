# tooling/l0/wiring — 浏览器接线层

这一层不是第二个产品实现，而是 TS 服务与 classic 页面之间的**适配器**：平台 IO（`window` /
`localStorage` / `fetch` / DOM / 定时器 / 壳调用）留在这里，决策与状态留在 `services/**`、
`core/**`、`lib/**` 的纯 TS 里。

## 产物怎么来的

`tooling/l0/emit.mjs` 对每个登记的服务做三件事：

1. 用 Node 的 `stripTypeScriptTypes` 剥掉类型（不可擦语法直接报错）；
2. 去掉顶层 `export` 前缀，按 `SOURCE_PARTS` 把宿主与有序源片段拼成一个函数体；
3. 接上本目录登记的接线文件，整体包进一个 IIFE；宿主原本导出的名字在末尾桥回 `globalThis`。

一张登记表对应一个产物：`WIRINGS`（`services/**` → `public/services/**`）、`CORE_WIRINGS`
（`core/**` → `public/shared/core/**`）、`LIB_WIRINGS`（`lib/**` → `public/shared/lib/**`）。
`tooling/l0/wiring/` 下的 `.ts` 数量与发射服务数一一对应；新增服务必须同时写接线文件并在
`emit.mjs` 加一行，否则 `--check` / `emit` 直接判红。

## 当前边界

### 1. `WIRING_PARTS` 只有文件夹知识库一条

`tooling/l0/wiring-parts.mjs` 的 `WIRING_PARTS` 当前只登记 `services/memory/kb-library.ts`：
`kb/00-core.ts`（存储与引擎端口）→ `kb/10-sources.ts`（三种文件夹源）→ `kb/20-ui.ts`（管理器
浮层）→ `kb-library.ts`（宿主）。四段共享一个 IIFE，**拼完再剥类型**（每段自己不是可解析文件：
首段只开 IIFE、宿主只关）；每段首行的 `l0-wiring-part:` 让逐文件语法门跳过，产物整体照常解析。

三个最早的超大接线——`chat/app.ts → app.js`、`ui/settings.ts → settings.js`、
`tools/agent/tools.ts → tools.js`——改走 `emit.mjs` 的 `SOURCE_PARTS`：宿主只做装配，域工厂按
目录拆成独立 TS 文件（`services/chat/app/`、`services/ui/settings/`、
`services/tools/agent/tools/`），接线壳只剩平台端口与冻结名发布。`WIRING_PARTS` 保留为
classic 接线拆分的扩展点，不是历史残留。

### 2. 大接线统一成「`deps.ts` + TS 域工厂 + <100 行接线壳」

前两轮完成的 18 个大接线与第三轮并行改造的 25 个大接线采用同一种形状：

- `services/<域>/<切片>/deps.ts` 是切片里唯一读取兄弟门面、`window` 与 `localStorage` 的文件；
- 每个域工厂接收一个 `Deps` 对象，不直接碰平台；
- `tooling/l0/wiring/<name>.ts` 只负责构造 `Deps`、调用工厂、发布冻结名，行数压到 100 以下。

判断标准不是行数，而是「这个文件是否做决定」：做决定的下沉到 TS，只做绑定与注入的留在接线层。
因此不要因为一个接线只有几行就把它合并回服务——那会把平台依赖重新拖进可测试的纯逻辑。

### 3. 剩余的小文件是单职责适配器

小于 100 行的接线分三类，都是真实职责而不是「假模块化」：

- **事件/存储适配**：把 `localStorage`、`fetch`、定时器、`document` 事件包成服务要的端口
  （如 `chat-realtime.ts`、`sync-indicator.ts`）；
- **页面挂载**：在 boot 时机把服务挂到 DOM 或启动一个观察器（如 `trace-boot.ts`、
  `settings-footer-keeper.ts`）；
- **契约标记**：服务的行为全在 TS，接线只发布冻结名或给 `emit` 的映射表留一个落点
  （如 `tool-*.ts` 的三行说明文件）。

它们的共同点是：删掉任何一个，都会让「服务 → 页面」的接线断掉；它们不是可以顺手合并的
样板文件。

### 4. `window.__*` 契约面只剩 7 个跨文档 IPC

这些名字留在页面全局，是因为主文档的 `hostApi` 访问不到 iframe / 工具页自己的 `window`，
属于跨文档协议而不是普通模块桥：

| 名字 | 所在文档 | 作用 |
|---|---|---|
| `__stage` | 工具页（sandbox / council） | iframe 在自己的 window 上注册舞台协议；宿主经 `targetWindow` 读取 |
| `__stageCall` | 工具页 | `panel-frame` 注入脚本的幂等守卫与调用桥标记 |
| `__sim` | 沙箱页 | 沙箱内核总线（实体 / 地图 / 裁决），同文档共享 |
| `__simReady` | 沙箱页 | 启动完成握手 |
| `__simError` | 沙箱页 | 启动失败握手 |
| `__rafCount` | 沙箱页 | 同文档诊断探针 |
| `__rafProbeInstalled` | 沙箱页 | rAF 探针幂等标记 |

唯一豁免清单是 `tooling/typecheck/contract-allowlist.json`；`check-contracts` 会校验这份清单与
实际直读一致，清单外的 `window.__*` 直读一律判红。其余跨文件桥都是非 `__` 名字
（`window.escapeSvc`、`window.backupSvc`、`window.panelSvc` 等），或经
`window.hostApi.provide(...)` 注册。

### 5. 产物是生成物

`public/services/**`、`public/shared/core/**`、`public/shared/lib/**` 下由 emit 生产的 `.js`
**不要手改**：下一次 `--check` 会把它判成漂移，而且手改内容会在重发射时被覆盖。改源后跑：

```sh
node tooling/l0/emit.mjs --write    # 重发射全部 emit 产物
node tooling/l0/build.mjs --write   # 重打 bundle 页产物（改到 bundle 源时）
```

CI 用对应的 `--check` 验证产物与源同步。行尾空白由 emit 统一清理，接线文件本身也保持无行尾
空白，`git diff --check` 应始终为 0。

## 改接线时的约定

- 只发布已经登记的冻结名；新增或改名契约先改 `tooling/typecheck/` 下的登记与 allowlist；
- 晚加载的全局一律按调用时解析（`function () { return window.X; }`），不要启动时快照；
- 接线文件是 classic 脚本语义：运行期只有语句，不写值 `import`/`export`。类型只放在文件末尾的
  **类型面**（`import type …` / `declare const …` / 末尾 `export type {};`）：emit 先剥类型再拼产物，
  整段擦成空白后由尾部清理吃掉，产物字节不变。不要把类型注解写进运行行——擦除会留下行内空格，
  产物字节就漂了；
- 注释解释「为什么」，不写日期、批次号或迁移考古；历史由 git 记录，不靠源码正文。
