# tooling/ — 构建、生成与门禁

这里放所有**不随运行时页面加载**的工具。根目录原来分散着 `l0/`、`scripts/`、`bundles/`、`app/boot.ts`，它们都只服务构建与检查，收到一个文件夹后根目录只剩产品代码、部署数据与文档。

| 子目录 / 文件 | 职责 |
|---|---|
| `boot.ts` | boot 行加载器的唯一真源；`l0/build.mjs` 逐字提取，测试锁住两侧一致 |
| `l0/` | 启动层生成器：`prepare`（唯一物化入口：gen-prompts → emit → bundle → tools-manifest → build）、`emit`（TS→classic 产物）、`build`（boot 清单/启动行）、`prod`（生产压缩覆盖层）、`prod-index`（生产 boot 行）、`boot-line`（dev/prod 共用的 boot 行渲染与哈希）、`tools-manifest`、`wiring` 接线、`wiring-parts` 拆件 |
| `scripts/` | 门禁与运维：语法/类型/契约/文档/i18n 检查、回归入口、公开导出与同步、本机宿主 staging |
| `bundles/` | agent 工具清单的声明契约（`schema.json`、`tools.json`、捕获件） |
| `typecheck/` | 独立 TypeScript 工具链（`contracts.json` 会随公开导出，其余依赖不进公开树） |
| `build/` | 公开镜像的最小构建清单（只依赖 esbuild，`npm ci --prefix tooling/build`）；私有开发用上面的 `typecheck/` |

## 常用命令

```bash
node tooling/l0/prepare.mjs                  # 唯一物化入口：重建 public/**/*.js、bundle 侧车、boot 行与提示词注册表
node tooling/scripts/check-syntax.mjs        # 真实语法门
node tooling/scripts/codemap.mjs find <词>   # 功能/符号 → 候选源文件（默认不含 public/）
node tooling/scripts/codemap.mjs file <path> # 文件的导出/导入、产物、接线、boot、测试
node tooling/scripts/codemap.mjs feature <名># 域目录 + 宿主/接线/测试聚合视图
node tooling/l0/emit.mjs --write             # 单跑：重发射 services/core/lib 产物
node tooling/l0/build.mjs --write            # 单跑：重写 boot 行与工具页目录
node tooling/l0/tools-manifest.mjs --write   # 单跑：重生成 agent 工具清单
node tooling/scripts/run-regression.mjs      # 全量回归（每次启动先跑 prepare；SKIP_PREPARE=1 跳过）

# 生产压缩（可选通道，产物不进库；默认开发产物一个字节都不动）
node tooling/l0/emit.mjs --minify --write    # = prod.mjs --write：压缩 203 个产物 + 外部 sourcemap → build/prod/
node tooling/l0/emit.mjs --minify --check    # 源 → 压缩产物逐字节自证
node tooling/l0/build.mjs --minify --write   # 用压缩产物哈希生成 build/prod/public/index.html 的 boot 行
node tooling/l0/build.mjs --minify --check   # 生产 boot 行自证
node tooling/l0/bundle.mjs --write --minify  # 可选：mobile-shell / 工具页 bundle 也压缩（默认不压；
                                             # 会改写入库产物，只在发布构建时用，日常 --check 仍按未压缩形态比对）
```

改 `services/**/*.ts` 后跑 `prepare`（或单跑 `emit --write`）；改 `tooling/l0/scripts.json` 后跑 `build --write`；改工具声明后跑 `tools-manifest --write`。产物全部 gitignore，`prepare` 是唯一物化入口，`--check` 会在 CI 抓脱钩。

生产压缩通道把产物写进 `build/prod/public/`（`/build/` 已 gitignore）：文件名/URL 与开发产物一致，只有字节是压缩版，外加同名 `<文件>.js.map` 与 `build/prod/prod-manifest.json`。发布 = 把这份覆盖层拷到 `public/` 之上（或让部署直接指向它），回退 = 删掉 `build/prod/`。它不读也不写 `public/` 里的开发产物，所以日常 `emit --check` / `build --check` 永远不会因生产产物判红。
