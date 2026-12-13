# RP 能力档收窄施工记录（2026-12-05）

分支 `feat/rp-capability-tier-1205` / worktree `.wt-rp-capability-1205`，基线 main `8f04d8f9`。

> 原计划派子代理执行；子代理 77 分钟零改动零提交（本会话第五次长任务卡死），已终止，改由主代理直接施工。

## 一、补三个漏标的 destructive（独立可合）

**为什么必须做**：内核只对 `destructive` 调权限闸门（`services/agent/agent-kernel.ts:377`）。这三个工具没有标记，而 `runCharacterAgent` 的默认闸门"一律拒绝"（`services/agent/peer-calls.ts`），所以它们的实际效果是**无确认直接执行**。

| 工具 | 位置 | 标记方式 | 理由 |
|---|---|---|---|
| `local_write_file` | `services/local/local-exec-tools.ts:251` | `destructive: true` | 纯写 |
| `local_run_command` | `services/local/local-exec-tools.ts:285` | `destructive: true` | 任意程序执行 |
| `stage_call` | `services/ui/stage-tools.ts:265` | **谓词** `stageCallIsDestructive` | 同一个工具可能只读也可能改 |

`stage_call` 的谓词：`state` / `preview` / `terrainDataURL` 判为无害；其余（`editCell` / `act` / `facility.place`）判为破坏性；**没给函数名时保守判破坏性**。

**类型面同步**：
- `services/local/local-exec-tools.ts` 的 `LexTool` 接口加 `destructive?` 字段（否则 TS2353）
- `services/ui/stage-tools.ts` 的 `ToolDef` 接口加 `destructive?` 字段

## 二、`EXTRA_TOOL_GROUPS` → 显式 allow-list

### 改前（漏洞所在）
```ts
const EXTRA_TOOL_GROUPS = ["__agentWorkspace", "__sourceTools", "__localExecTools", "__stageTools"];
// attachExtraTools 里 group.defineTools(registry) —— 整组直挂，绕过 char 档的 allow-list
```

`CHAR_TOOLS` 本身是对的（只读），但 `attachExtraTools` 在建完之后整组塞进去。所以"char 档只读"是假的。

### 改后
```ts
interface ExtraGroupSpec { group: string; allow: readonly string[] }

const RP_EXTRA_GROUPS: readonly ExtraGroupSpec[] = [
  { group: "__agentWorkspace",  allow: ["list_files", "read_file", "search_file"] },
  { group: "__sourceTools",     allow: ["list_source", "read_source", "search_source", "list_artifact", "read_artifact"] },
  { group: "__localExecTools",  allow: ["local_list_dir", "local_read_file"] },
  { group: "__stageTools",      allow: ["stage_list", "stage_view"] },
];
```

挂载走 `filteredRegistry(registry, allow)` —— 一个只转发白名单名字的包装注册表。不在名单上的 `define` 被静默吞掉，**工具根本不会进注册表**，因此不会进 schema，模型看不到也就不会去试。

这就是所有者要的："不该给的工具就不该出现在 schema 里"。不是"出现但被拒绝"。

### RP 档最终能力集

| 类别 | 给 | 不给 |
|---|---|---|
| 工作区 | `list_files` `read_file` `search_file` | `write_file` `edit_file` `delete_file` `export_file` |
| 源码 | `list_source` `read_source` `search_source` `list_artifact` `read_artifact`（全只读） | — |
| 本机 | `local_list_dir` `local_read_file` | `local_write_file` `local_run_command` |
| 舞台 | `stage_list` `stage_view` | `stage_open` `stage_close` `stage_call` |
| 编排 | — | `delegate_to_agent` `convene_meeting` `invite_character`（`MA_GATED` 门控） |

## 三、回归锁（全部反向验证过）

| 锁 | 文件 | 撤掉修复后 |
|---|---|---|
| RP 注册表不含 `local_write_file` / `local_run_command` / `*_file` 写类 | `test/peer-calls.test.mjs` | **红**（`18 !== -1`） |
| RP 注册表不含 `stage_open` / `stage_close` / `stage_call` | 同上 | **红** |
| 只读工具仍在（防一刀切） | 同上 | 绿（这条不该红） |
| `local_write_file` / `local_run_command` 有 destructive | `test/local-exec-tools.test.mjs` | **红**（`undefined`） |
| 只读工具不得标 destructive | 同上 | 绿 |
| `stage_call` 的 destructive 是谓词且按函数名判定 | `test/stage-tools.test.mjs` | **红**（`typeof undefined`） |

三个测试文件**早已登记**在 `tooling/scripts/run-regression.mjs`（`平级角色调用` / `本机执行工具组` / `内容画布工具组`），所以新锁自动生效，无需改回归表。

## 四、门禁结果

```
check-syntax   959 个脚本全部通过
check-types    0 条错误与基线一致；类型逃逸 3 处、未新增
run-regression 1 项失败 — cfw 键注册表（基线即红）
```

**唯一红项**：`check-cfw-registry.mjs:48` 硬编码扫主仓 `OwnChat`，报 `cfw_plugins_v1`（另一会话未跟踪文件）。与本分支无关。

## 五、一个差点判断错的地方（记录给后来人）

我先在 `services/agent/peer-calls.ts` 里看到 `env.toolGroup` 只有声明、`grep toolGroup services/` 零命中，一度以为 `attachExtraTools` 是死代码、漏洞不成立。

**实际 `env` 是在 wiring 层注入的**：`tooling/l0/wiring/agent-peer-calls.ts:47-52` 的 `browserCaps()` 里 `caps.env = { ..., toolGroup: (name) => window[name] }`。`relay.ts:155` 的 `peerCalls.create({...})` 不传 `env` 是因为 wiring 会补。

**教训**：只看 `services/` 会得出"死端口"的错误结论；端口注入在 `tooling/l0/wiring/`，必须连 wiring 一起看。这和记忆里"门面名 ≠ 实现名"是同一类陷阱。

## 六、未做的事

- **PeerSession 原语**未落地。
- **turn 键仍是 `(convId)` 单键**（`services/agent/turn-runtime.ts:111`），同会话内 N 角色并行仍不可能。
- **work 档没有收窄**：`profile:"full"` 的 main agent 行为未变，本分支只裁 RP 档。
