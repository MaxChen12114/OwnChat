#!/usr/bin/env node
// tooling/l0/emit.mjs — 服务层 TS → classic 产物 发射器（四层架构：services/** 的浏览器通道）
// ─────────────────────────────────────────────────────────────
// 为什么需要它：services/** 是 TS 源（check-types 管、Node 22+ 可直接 import），但
// 浏览器 boot 清单加载的是 classic script。类型剥离用 Node 内置 stripTypeScriptTypes
//（无第三方依赖、无 tsc：tsc 不进内环）。
//
// 两条发射形状：
//   · 服务形状（WIRINGS/CORE_WIRINGS/LIB_WIRINGS）：剥离体 + 接线文件，整体包进 IIFE；
//   · 固定 URL 形状（PLAIN_SOURCES，2026-11-30）：Service Worker / SW 注册槽位 / 外部页协议胶水。
//     它们的 URL 与全局作用域姿态本身就是契约（scope、boot 槽位、第三方页 <script src>），
//     所以不进 bundle，产物 = 剥离后的源本身（无接线、无 IIFE）。
//
// 接线模板 = tooling/l0/wiring/<name>.js 真实文件（2026-11-14 从内嵌字符串数组迁移为文件：
// 引号嵌套在字符串数组里是转义地狱，改三次错三次；文件版可读、可审、可测）。
// 产物 = 剥离体 + 接线文件内容，字节比对兜底。
//
// 约束与降级：
//   · TS 源必须「可擦除」（无 enum / namespace / 参数属性）—— 剥离器遇到不可擦语法
//     会直接抛错（fail-closed）；
//   · 剥离后把顶层 `export` 前缀去掉（classic 无 export），产物底部接接线文件；
//   · CI 是 Node 20 没有剥离 API：--check 在无剥离 API 时跳过并提示（产物由 prepare
//     在构建期物化、不入库，不会假绿）；--write 在无剥离 API 时红（改源不重发射必须红，不许静默）。
//
// 用法：
//   node tooling/l0/emit.mjs            # 报告（每个服务：产物是否与源同步）
//   node tooling/l0/emit.mjs --check    # 有漂移 → 退出码 1
//   node tooling/l0/emit.mjs --write    # 重发射产物（日常走 tooling/l0/prepare.mjs）
//   node tooling/l0/emit.mjs --minify --write|--check
//                                       # 生产压缩（薄委托给 tooling/l0/prod.mjs）：
//                                       # 产物落到 build/prod/public 覆盖层，public/ 一个字节都不动。
//                                       # 默认开发形态与压缩形态是两条通道：日常 --check 永远不会
//                                       # 因压缩产物判红，压缩产物也永远不入库。
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
// 静态导入 + 运行时探测：Node 20（CI）没有这个 API → 优雅降级；
// 之前用动态 import 在 Windows Node 24 上触发 libuv 断言崩溃（进程退出竞态），勿改回去。
import * as nodeModule from "node:module";
import { WIRING_PARTS } from "./wiring-parts.mjs";
const stripTypeScriptTypes = typeof nodeModule.stripTypeScriptTypes === "function" ? nodeModule.stripTypeScriptTypes : null;

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "../..");

/** 服务 → 接线文件（相对仓根）。新增服务 = 加一行 + 写一个 tooling/l0/wiring/<name>.js。
 * 拆分大件走 tooling/l0/wiring-parts.mjs 的 WIRING_PARTS；命中时忽略本表登记的单文件内容，但仍要求
 * 本表登记宿主文件（保持登记表可解析、测试有锚）。
 * 导出给 tooling/scripts/codemap.mjs：查询入口直接读这四张表，不另抄一份索引。 */
export const WIRINGS = {
  // Silent-catch sink (2026-11-28): one tag-counting `swallow(tag, e)` for the wiring's hundreds of
  // intentionally-silent catches. Boot row is the FIRST business module — every later wiring may
  // call `swallow` from inside a catch, and the dev console (early in the list) already does.
  "services/ui/swallow.ts": "tooling/l0/wiring/swallow.ts",
  // Bot avatar (2026-12-11): one original animated blob + one rAF ticker for every `.avatar.bot`.
  // Must exist before the first chat row is painted; the service also rescans on mutation.
  "services/ui/bot-avatar.ts": "tooling/l0/wiring/bot-avatar.ts",
  // Platform port (B4): the only shell-name reader; must load before version-painter and every
  // other Tauri consumer in tooling/l0/scripts.json.
  "services/platform/tauri.ts": "tooling/l0/wiring/tauri.ts",
  // Unified storage port (T2): the facade picks an adapter, the three adapters register themselves,
  // and db-http is the only HTTP implementation (d1 = same origin, node = sidecar origin + token).
  // Boot order (tooling/l0/scripts.json): runtime → db → db.js (facade) → db-search → db-http → the three
  // adapters. The facade may precede the adapters because it resolves on the first get().
  "services/platform/db.ts": "tooling/l0/wiring/db.ts",
  "services/platform/db-http.ts": "tooling/l0/wiring/db-http.ts",
  "services/platform/db-d1.ts": "tooling/l0/wiring/db-d1.ts",
  "services/platform/db-node.ts": "tooling/l0/wiring/db-node.ts",
  "services/platform/db-tauri.ts": "tooling/l0/wiring/db-tauri.ts",
  // Hot-window KV (T4-B): synchronous mirror + coalescing write queue over the shell's kv_* commands,
  // preloaded once; the web sibling is localStorage with the same port shape. Boot row sits with the
  // storage block, before auth, because the host provider's key seam reads it and the first-run
  // wizard (loaded late) writes its flags there.
  "services/platform/storage.ts": "tooling/l0/wiring/storage.ts",
  // Host provider (T4-B): decides transport/key/db for the fixed-origin shell, installs the fetch
  // router for the existing relative /api|/sync|/img call sites, and reads /api/runtime when T4-C
  // ships (a missing endpoint is a recorded fallback, never a boot failure). MUST load before
  // services/auth/token.js so the auth wrapper sees the already-rewritten URL. The shell probe, the
  // pre-router fetch capture, the gate, the router and the saved-base handshake are the typed
  // factories under services/platform/host/.
  "services/platform/host.ts": "tooling/l0/wiring/host.ts",
  // Local endpoint table: the one home for every optional local service default (council, source,
  // artifacts, local-exec, PC bridge, sandbox, ComfyUI). Consumers read `endpointsSvc` at call time;
  // boot row sits right after the host provider and before every consumer.
  "services/platform/endpoints.ts": "tooling/l0/wiring/endpoints.ts",
  // First-run wizard (T4-B): should-show / step / key-validation decisions here; the modal, the shell
  // calls and the legacy localStorage writes in the wiring. Loads after providersSvc and settings.
  "services/platform/oobe.ts": "tooling/l0/wiring/oobe.ts",
  // Deploy executor (T4-C 2026-11-28): declarative packs, dry-run preview, journaled resume,
  // verify-fail stop and LIFO rollback. Ports arrive per call from the settings card.
  "services/platform/deployer.ts": "tooling/l0/wiring/deployer.ts",
  "services/cost/ledger.ts": "tooling/l0/wiring/cost.ts",
  // Session event truth (T3-D, 2026-11-28): append-only `session_events` plus the same-transaction
  // `messages` projection; `replay` rebuilds the projection and repairs a missing `turn/end` once.
  // The DbPort is late-bound because this script loads before the app but after the facade.
  "services/session/events.ts": "tooling/l0/wiring/session-events.ts",
  // Backup / restore (T3-E): full-table ZIP export and wholesale import that rebuilds the message
  // and summary projections from `session_events` via the service above. Ports: DbPort, the two
  // ZIP cores (lazy-loaded), the session-events truth and an alert channel. The card and the two
  // platform exits live in the wiring.
  "services/data/backup.ts": "tooling/l0/wiring/backup.ts",
  "services/session/store.ts": "tooling/l0/wiring/session.ts",
  "services/conv/store.ts": "tooling/l0/wiring/conv.ts",
  // Per-conversation prior summaries (2026-11-25): the table, the one-shot legacy migration and
  // the delete/clear cascades; the host keeps only the synchronous in-memory mirror.
  "services/conv/summary.ts": "tooling/l0/wiring/conv-summary.ts",
  "services/usage/stats.ts": "tooling/l0/wiring/usage.ts",
  "services/conv/autoname.ts": "tooling/l0/wiring/autoname.ts",
  "services/memory/core.ts": "tooling/l0/wiring/memory.ts",
  // Memory settings (2026-11-25): defaults/clamps in one table; mounted on __memCore.config.
  "services/memory/config.ts": "tooling/l0/wiring/memory-config.ts",
  // End-of-reply auto writer (2026-11-26): one decision point for the agent turn and ordinary chat.
  "services/memory/auto-write.ts": "tooling/l0/wiring/memory-auto.ts",
  // B3（2026-11-14）：char-memory L3/L4 层并入 memory 域。T3-A（2026-11-28）：底座换 kb_* SQL，
  // 一次性 IDB 迁移与 v1 导入 UI 在接线层
  "services/memory/char-memory.ts": "tooling/l0/wiring/char-memory.ts",
  // 2026-11-26 文件夹知识库：库实体 + 文件夹索引/增量同步 + 可见范围；接线拆成 kb/*.ts 四段，
  // 宿主编在 tooling/l0/wiring/kb-library.ts。产物只挂 charMemory.lib（零新冻结名）。
  "services/memory/kb-library.ts": "tooling/l0/wiring/kb-library.ts",
  // B1 chat 域（2026-11-14）：实现迁 services/chat/，冻结名在接线层继续挂
  "services/chat/retry.ts": "tooling/l0/wiring/retry.ts",
  "services/chat/request.ts": "tooling/l0/wiring/request.ts",
  "services/chat/text-format.ts": "tooling/l0/wiring/text-format.ts",
  "services/chat/reasoning.ts": "tooling/l0/wiring/reasoning.ts",
  // chat 域剩余存量（2026-11-14 并行搬迁）：源 services/chat/*.ts，冻结名在接线层继续挂
  "services/chat/markdown.ts": "tooling/l0/wiring/markdown.ts",
  "services/chat/pipeline.ts": "tooling/l0/wiring/pipeline.ts",
  "services/chat/context.ts": "tooling/l0/wiring/context.ts",
  // Auto-compaction runner (2026-11-26): pairing-safe cutoff, shared by ordinary chat and agent.
  "services/chat/compact.ts": "tooling/l0/wiring/chat-compact.ts",
  // Turn formalization (T4-A, 2026-11-28): the pure send/cancel/retry plan and the five turn trace
  // events. Both are decision-only products; the send paths execute what they return.
  "services/chat/turn-plan.ts": "tooling/l0/wiring/turn-plan.ts",
  "services/chat/turn-events.ts": "tooling/l0/wiring/turn-events.ts",
  // Chat attachments (2026-11-15): DOCX/XLSX/CSV text extraction, ZIP reader as a port.
  "services/chat/doc-extract.ts": "tooling/l0/wiring/doc-extract.ts",
  // Image quota (2026-11-15): daily counter arithmetic here, fetch interception in the wiring.
  "services/image/quota.ts": "tooling/l0/wiring/image-quota.ts",
  // Image prompt cache (2026-11-15): TTL/LRU arithmetic here, fetch replay in the wiring.
  "services/image/cache.ts": "tooling/l0/wiring/image-cache.ts",
  // Image portrait (2026-11-15): prompt composition here, provider call and base-image hand-off
  // in the wiring.
  "services/image/portrait.ts": "tooling/l0/wiring/image-portrait.ts",
  // Chat photos (2026-11-15): chat semantics only; the pipeline module stays a classic script.
  "services/image/chat.ts": "tooling/l0/wiring/image-chat.ts",
  // Image channels (2026-11-15): channel data and its merge stamps here, localStorage in the wiring.
  "services/image/channels.ts": "tooling/l0/wiring/image-channels.ts",
  // Image pipeline (2026-11-15): request shapes and workflows here, every fetch in the wiring.
  "services/image/common.ts": "tooling/l0/wiring/image-common.ts",
  // Avatars and expression packs (2026-11-15): map/instruction semantics here, the edit call and
  // both settings cards in the wirings.
  "services/image/avatar.ts": "tooling/l0/wiring/image-avatar.ts",
  "services/image/expressions.ts": "tooling/l0/wiring/image-expressions.ts",
  // One-click generation (2026-11-15): prompt templates and SSE parsing here, panels in the wiring.
  "services/image/quickgen.ts": "tooling/l0/wiring/image-quickgen.ts",
  // Local album (2026-11-15): capture/eviction policy here, IndexedDB and the modal in the wiring.
  "services/image/album.ts": "tooling/l0/wiring/image-album.ts",
  // Workshop gallery (2026-11-15): metadata list semantics here, storage and the tab in the wiring.
  "services/image/gallery.ts": "tooling/l0/wiring/image-gallery.ts",
  // Chat photo signals (2026-11-15): marker parsing and send policy here, bubbles in the wiring.
  "services/image/chat-text.ts": "tooling/l0/wiring/chat-image-text.ts",
  // Channel card (2026-11-15): draft building and validation here, the panes in the wiring.
  "services/image/channels-ui.ts": "tooling/l0/wiring/image-channels-ui.ts",
  // Workshop shell (2026-11-15): resolution table, request plans and badge strings here, DOM in the
  // wiring.
  "services/image/embed.ts": "tooling/l0/wiring/image-embed.ts",
  // Access token (2026-11-15): which URLs carry it and how a password attempt is judged here, the
  // store and the fetch wrapper in the wiring.
  // Access token (2026-11-15): which URLs carry it and how a password attempt is judged here, the
  // store and the fetch wrapper in the wiring.
  "services/auth/token.ts": "tooling/l0/wiring/auth.ts",
  // Developer console (2026-11-15): capture ring, SSE re-assembly, record shaping and export
  // composition in the engine; fetch interception, IndexedDB and every panel surface in the wiring.
  "services/dev/console.ts": "tooling/l0/wiring/dev.ts",
  // Private mode (2026-11-15): derived content mode and the write/remove plans here, DOM in the wiring.
  "services/auth/unlock.ts": "tooling/l0/wiring/unlock.ts",
  // Turn registry (2026-11-15): the whole lifecycle here, the frozen global name in the wiring.
  "services/agent/turn-runtime.ts": "tooling/l0/wiring/turn-runtime.ts",
  // Top-level mode (2026-11-15): payload assembly and conversation follow here, the button in the wiring.
  "services/conv/app-mode.ts": "tooling/l0/wiring/app-mode.ts",
  // Status panel (2026-11-15): snapshot math and section HTML here, both hosts and the refresh loop
  // in the wiring.
  "services/ui/status-panel.ts": "tooling/l0/wiring/status-panel.ts",
  // Theme (2026-11-15): style/scheme derivation, track tables and deck persistence here; the DOM
  // apply, Web Audio mixer and settings wiring stay here.
  "services/ui/theme.ts": "tooling/l0/wiring/theme.ts",
  // Chat UX (2026-11-15): turn-delete span, sidx parsing, resend give-up and scroll-follow rules
  // here; the row buttons, observers and scroll listeners in the wiring.
  "services/ui/chat-ux.ts": "tooling/l0/wiring/chat-ux.ts",
  // Chat appearance (2026-11-17): the per-device font / text-effects plan (option normalization,
  // preset lookup, preview payload) here; localStorage and the DOM in the wiring.
  "services/ui/chat-appearance.ts": "tooling/l0/wiring/chat-appearance.ts",
  // Chat extras (2026-11-17): quote/code-block action menus and jump-back card rules here; the
  // bubble listeners, clipboard and scroll hand-off in the wiring.
  "services/ui/chat-extras.ts": "tooling/l0/wiring/chat-extras.ts",
  // Settings footer keeper (2026-11-17): keeps the version tag and footer at the end of the
  // settings panel; runs once at boot, no frozen contract.
  "services/ui/settings-footer-keeper.ts": "tooling/l0/wiring/settings-footer-keeper.ts",
  // Tool-page sidebar (2026-11-25): catalog parsing, the defensive re-sort, field coercion and the
  // icon fallback here; every DOM lookup and append in the wiring.
  "services/ui/tools-pages.ts": "tooling/l0/wiring/tools-pages.ts",
  // Declarative control bindings (2026-11-27): the per-control five-step chain (find / reflect /
  // listen / write / storage fallback) collapses into one bindToggle/bindNumber/bindText call;
  // DOM arrives as a port, service-vs-fallback as the presence of read/write. Published as a
  // non-`__` global (window.bindEl) and must load before the settings wiring, whose cards are the
  // first consumers.
  "services/ui/bind.ts": "tooling/l0/wiring/bind.ts",
  // Settings card shell (2026-11-28): the card/h4/p/settings-tip skeleton and the per-card q()
  // helper in one factory; mount placement, idempotency and the error fence stay with declareCard.
  // Published as a non-`__` global (window.cardShell) and must load before the settings wiring,
  // whose cards are the first consumers.
  "services/ui/settings-card.ts": "tooling/l0/wiring/settings-card.ts",
  // Settings generation parameters (2026-11-17): overlay parse/merge/presets here ("blank means do
  // not interfere"); localStorage and the card's inputs in the wiring/settings.js.
  "services/ui/settings-gen-params.ts": "tooling/l0/wiring/settings-gen-params.ts",
  // Settings toggles (2026-11-17): the switch table (key/polarity/class) and its two polarities
  // here; checkboxes, <html> class flips and localStorage in the wiring.
  "services/ui/settings-toggles.ts": "tooling/l0/wiring/settings-toggles.ts",
  // Settings category nav (2026-11-17): the visibility gates (dev mode, shell-only voice tab) and
  // the remembered-category fallback here; tab DOM and localStorage in the wiring.
  "services/ui/settings-cat-nav.ts": "tooling/l0/wiring/settings-cat-nav.ts",
  // Settings card order (2026-11-18): the frozen mount order with one ordering reason per card;
  // the panel walks the plan through its mapping table instead of line-ordered calls.
  "services/ui/settings-card-order.ts": "tooling/l0/wiring/settings-card-order.ts",
  // Settings autoname (2026-11-18): the master/sub gating rule and its two mixed-polarity keys
  // here; checkboxes in the settings wiring.
  "services/ui/settings-autoname.ts": "tooling/l0/wiring/settings-autoname.ts",
  // Agent-personalization instruction budget (2026-11-21): byte cap, trim/empty-save rule and the
  // trimmed read shared by settings.js (write) and engine/app.js (request injection); IO in wiring.
  "services/ui/settings-personalize.ts": "tooling/l0/wiring/settings-personalize.ts",
  // Agent tools settings (2026-11-21): access-mode whitelist, round ceiling and tool-profile rules,
  // shared with services/agent/registry.ts on the read side; storage IO stays in the wiring.
  "services/ui/settings-agent-tools.ts": "tooling/l0/wiring/settings-agent-tools.ts",
  // Chat-background settings (2026-11-21): stored bg shape, asymmetric slider parsing, centre label,
  // upload ceiling and apply/clear key rules; DOM, file picker and status text stay in settings.js.
  "services/ui/settings-background.ts": "tooling/l0/wiring/settings-background.ts",
  // Appearance-tab polarities (2026-11-27): rich effects are opt-in, idle memory is opt-out and
  // language is en/zh. The old mobile-tabs defaults were deleted with the legacy bottom bar;
  // localStorage and the DOM stay in settings.js; the bridge is a non-`__` global.
  "services/ui/settings-appearance.ts": "tooling/l0/wiring/settings-appearance.ts",
  // DeepSeek kit switches (2026-11-25): two keys and the literal-"1" rule here; localStorage and the
  // cards in settings.js. Shared with prompt-profile's deepseekKitPayload read side.
  "services/ui/settings-deepseek-kit.ts": "tooling/l0/wiring/settings-deepseek-kit.ts",
  // Persona switch (2026-11-25): the missing-means-on default here; localStorage and the broadcast
  // in settings.js. Shared with engine/app.js's cached useBuiltin reader.
  "services/ui/settings-persona.ts": "tooling/l0/wiring/settings-persona.ts",
  // Settings page shell (2026-11-25): page-level keys, the synced-control table and the open/sync
  // normalizations here; the whole settings panel (cards, dialogs, listeners) is the wiring.
  "services/ui/settings.ts": "tooling/l0/wiring/settings.ts",
  // Deploy card + first-connect notice (T4-C 2026-11-28): pack catalogue, copy and preview text
  // here; pack fetch, backupSvc/syncSvc, localStorage and the three-way choice in the wiring.
  "services/ui/settings-deploy.ts": "tooling/l0/wiring/settings-deploy.ts",
  // Agent console (2026-11-25): event plans, status labels, formatting, the permission signature
  // and the write_file card shape here; elements, styles, timers and permission promises in the wiring.
  "services/ui/agent-console.ts": "tooling/l0/wiring/agent-console.ts",
  // Group chat (2026-11-25): @-mention matching, relay switches, the orchestration gate and the
  // group-chat prompt fragment here; app.js keeps the cards/storage reads and the send loop.
  "services/conv/group-chat.ts": "tooling/l0/wiring/group-chat.ts",
  // Model caps (2026-11-25): the screenshot-vision override and the known vision families here;
  // app.js reads the switch and passes the active model id.
  "services/chat/model-caps.ts": "tooling/l0/wiring/model-caps.ts",
  // System prompts (2026-11-26): preset filtering/sort/COT-in-fast and the agent-mode predicate
  // here; app.js reads the preset JSON and the card's presetIds snapshot.
  "services/chat/system-prompts.ts": "tooling/l0/wiring/system-prompts.ts",
  // Auto relay (2026-11-26): summon tag, barge pick, subset drop and the three delay formulas here;
  // app.js keeps the loop, typing, cancellation and sendOne.
  "services/conv/auto-relay.ts": "tooling/l0/wiring/auto-relay.ts",
  // Chat engine shell (2026-11-26): restore guard, summary normalization and flush debounce here;
  // the whole chat engine (DOM rows, SSE, billing, turns, agent loop) is the wiring.
  "services/chat/app.ts": "tooling/l0/wiring/app.ts",
  // Settings data-layer trio (2026-11-25): each key's normalization lives once in the service and
  // is shared with its read-side consumer via an equivalence lock (prompt-profile / source-tools);
  // localStorage + hostname IO stay in the wiring. Non-`__` globals keep the frozen contract surface.
  "services/ui/settings-web-search.ts": "tooling/l0/wiring/settings-web-search.ts",
  // Voice-input switch (2026-12-14): the one key behind the composer microphone, written from the
  // kit card and the cloud-voice card, read by both cards and the composer. Default on.
  "services/ui/settings-voice-input.ts": "tooling/l0/wiring/settings-voice-input.ts",
  "services/ui/settings-dev-tools.ts": "tooling/l0/wiring/settings-dev-tools.ts",
  "services/ui/settings-base-id.ts": "tooling/l0/wiring/settings-base-id.ts",
  // Multi-agent orchestration card (2026-11-25): the three switch defaults ("absent = on") and three
  // numeric caps, with the meetingMax default unified at 3 against peer-calls' read side. The six
  // keys and their clamps live once here; the switch/cap DOM loops stay in settings.js.
  "services/ui/settings-multi-agent.ts": "tooling/l0/wiring/settings-multi-agent.ts",
  // Custom-pricing card (2026-11-25): the `cfw_custom_pricing_v1` object guard and price validation
  // live once here, shared with cost/ledger's getCustomPricing via an equivalence lock. DOM stays in settings.js.
  "services/ui/settings-custom-pricing.ts": "tooling/l0/wiring/settings-custom-pricing.ts",
  // Reply-style card (2026-11-25): the three-value whitelist and default live once here, shared
  // with chat/request, peer-calls and app-mode's rp read via an equivalence lock. <select> DOM stays in settings.js.
  "services/ui/settings-reply-style.ts": "tooling/l0/wiring/settings-reply-style.ts",
  // Tool mode card row (2026-11-19): the full/directory gate, the effective-mode display rule and
  // the row model here; localStorage, the row DOM and the attach glue in the wiring.
  "services/ui/tool-mode-card.ts": "tooling/l0/wiring/tool-mode-card.ts",
  // Left sidebar toggle (2026-11-17): the mobile drawer open/close plan (auto-close decision and
  // Escape gate) here; listeners, matchMedia and the 60ms delay in the wiring.
  "services/ui/left-sidebar-toggle.ts": "tooling/l0/wiring/left-sidebar-toggle.ts",
  // Android shell marker (2026-11-17): the class plan from query param and storage here;
  // URLSearchParams, localStorage, classList and the three rebind events in the wiring.
  "services/ui/android-mark.ts": "tooling/l0/wiring/android-mark.ts",
  // Version painter (2026-11-17): shell-version read (plugin API then raw invoke) and the paint
  // plan here; __TAURI__ access, text sinks and the environment version mirror in the wiring.
  "services/ui/version-painter.ts": "tooling/l0/wiring/version-painter.ts",
  // Agent trace boot (2026-11-17): the bounded install poll (40 x 100ms) and the ready gate here;
  // window reads and the __agentTraceBoot diagnostics sink in the wiring.
  "services/agent/trace-boot.ts": "tooling/l0/wiring/trace-boot.ts",
  // Settings orphan sweeper (2026-11-17): the orphan decision and sweep counting here; lookups,
  // the MutationObserver, the click re-sweep and adoptions in the wiring.
  "services/ui/settings-orphan-observer.ts": "tooling/l0/wiring/settings-orphan-observer.ts",
  // Choices (2026-11-15): the [选项] block parser, bullet stripper, option normalization and the
  // auto-scan gate here; the stylesheet, panel DOM, send fallback chain, bubble TreeWalker strip
  // and the scanning observer in the wiring.
  "services/ui/choices.ts": "tooling/l0/wiring/choices.ts",
  // Attachments (2026-11-15): formatting, type colors, pending partition, restage plan, GC
  // keep-list, token estimation, fold threshold and expansion arithmetic here; the SQLite
  // attachments store (text/body split + one-time IndexedDB import), lightbox gestures,
  // pending-strip DOM and the async IO orchestration in the wiring.
  "services/ui/attachments.ts": "tooling/l0/wiring/attachments.ts",
  // Message list (2026-11-15): spacer math, near-bottom threshold, tool-turn collector, empty
  // shells, bubble hide/remove, stats lines and speaker cards here; the row factory, clear
  // whitelist, RAF scroll and the render loop in the wiring.
  "services/ui/message-list.ts": "tooling/l0/wiring/message-list.ts",
  // Conv list (2026-11-15): relative-time labels, the content signature, both redraw gates,
  // preview/title copy, menu placement geometry and the rename commit rule here; the sidebar
  // mount, stylesheet, row/menu/rename DOM and the poll/event wiring stay here.
  "services/ui/conv-list.ts": "tooling/l0/wiring/conv-list.ts",
  // Mobile shell (2026-11-16): scroll-to-hide decisions, menu placement and layout choice here;
  // the scroll listener, rAF throttle, node moves and matchMedia in the wiring.
  "services/ui/mobile-shell.ts": "tooling/l0/wiring/mobile-shell.ts",
  // Sidebar fold groups (2026-11-16): the wrap plan, fold resolution and toggle rules here; the
  // nav scan, wrapper nodes, stylesheet, listeners and observer in the wiring.
  "services/ui/sidebar-groups.ts": "tooling/l0/wiring/sidebar-groups.ts",
  // Tab strips (2026-11-16): the right strip answers "what should the whole strip look like after
  // this tap", never "what to do to the clicked button". Query passes, listeners and the three
  // automatic switches stay in the wiring.
  "services/ui/right-sidebar-tabs.ts": "tooling/l0/wiring/right-sidebar-tabs.ts",
  // Prompt editor (2026-11-16): preset ordering/grouping, library merge, JSON-source validation,
  // SillyTavern preset import, card mapping both ways, PNG chunks, world-row summaries and the import
  // report here; the modal, three panes, file inputs and drag-and-drop in the wiring.
  "services/ui/prompt-editor.ts": "tooling/l0/wiring/prompt-editor.ts",
  // Agent control console (2026-12-10): the left-sidebar surface for the two model-binding chains
  // and the studio protocol. The pure row projections and the three panes live under
  // services/ui/agent-control/; the adapter below is the only window reader. It replaces the two
  // Settings cards that read the never-published `appFacade` and always showed an empty list.
  "services/ui/agent-control.ts": "tooling/l0/wiring/agent-control.ts",
  // Deferred boot layer (2026-12-16): the entry → deferred-script table and the click gate. It sits
  // in the critical layer and is what makes settings / prompt-editor / agent-control load on first
  // use instead of before first paint. See services/ui/deferred-entry.ts for the contract.
  "services/ui/deferred-entry.ts": "tooling/l0/wiring/deferred-entry.ts",
  // Roleplay checkpoint plan (2026-11-18): entry sorting, pre-restore arguments and the refusal
  // text; pure functions, bridged onto globalThis for the DOM glue in js/text/ui.
  "services/ui/roleplay-checkpoint-plan.ts": "tooling/l0/wiring/roleplay-checkpoint-plan.ts",
  // Roleplay checkpoint UI (2026-11-25): the save/restore/list flow and every outcome here; the row
  // decoration, dialog, toast and MutationObserver in the wiring. Declares the plan bridge above.
  "services/ui/roleplay-checkpoint-ui.ts": "tooling/l0/wiring/roleplay-checkpoint-ui.ts",
  // Group-chat empty-state CTA (2026-11-16): the live-first / storage-fallback mode read and the
  // two-state button+copy plan here; DOM lookups, literal guidance strings and listeners stay in the
  // wiring. Publishes no global — the row's contract is the DOM it owns.
  "services/ui/fishbowl-cta.ts": "tooling/l0/wiring/fishbowl-cta.ts",
  // Chat attachments (2026-11-15): the pending-attachment state machine, message metadata
  // shaping, token estimation and the request-assembly expansion here; the SQLite attachment
  // store (legacy IndexedDB only as fallback/source), the chip/card DOM, the lightbox gestures,
  // the pending strip and the facade in the wiring.
  "services/ui/attachments.ts": "tooling/l0/wiring/attachments.ts",
  // Fishbowl (2026-11-15): tag parsing, name matching, speaker selection and limits here; the run
  // loop, LS accessors, tick event and hostApi calls are the typed factories under
  // services/agent/fishbowl/ (deps / state / settings / loop / product). The adapter publishes the
  // same eighteen-member `fishbowlSvc` global; the export bridge is unchanged.
  "services/agent/fishbowl.ts": "tooling/l0/wiring/fishbowl.ts",
  // Agent steps (2026-11-15): the brief line, step/panel states, summary text and the replay
  // dispatch here; CSS, DOM builders and the live controller in the wiring.
  "services/agent/steps.ts": "tooling/l0/wiring/agent-steps.ts",
  // Work/History core (2026-11-17): trace -> story/presence, time-ordered playback and the
  // History lane/SVG layout. Pure modules; no window.__* contract and no boot row until the panel.
  "services/agent/story.ts": "tooling/l0/wiring/agent-story.ts",
  "services/agent/playback.ts": "tooling/l0/wiring/agent-playback.ts",
  "services/ui/history-tree.ts": "tooling/l0/wiring/agent-history-tree.ts",
  // B2 model-router 域（2026-11-14）：providers/provider-merge/model-catalog/model-think
  "services/model-router/provider-merge.ts": "tooling/l0/wiring/provider-merge.ts",
  "services/model-router/providers.ts": "tooling/l0/wiring/providers.ts",
  // 2026-12-16 boot 分层：byoProviderSvc 从 settings 产品抽出。聊天发送路径（send/agent）在用户
  // 打开设置前就读它，所以它必须留在关键层；抽出来之后整个 settings 产品才能进延迟清单。
  "services/model-router/byo-provider.ts": "tooling/l0/wiring/byo-provider.ts",
  "services/model-router/model-think.ts": "tooling/l0/wiring/model-think.ts",
  "services/model-router/model-catalog.ts": "tooling/l0/wiring/model-catalog.ts",
  // A31 agent-host（2026-11-14）：循环体迁 services/agent/turn.ts（2026-11-17 目录并入 agent/），冻结名 __agentTurn 新契约
  "services/agent/turn.ts": "tooling/l0/wiring/agent-turn.ts",
  // T4-A: the per-turn compiled tool set with pre/execute/post (scoped registry, unload on dispose).
  "services/agent/tool-runtime.ts": "tooling/l0/wiring/tool-runtime.ts",
  // agent 域存量（2026-11-14 并行搬迁）：重试+看门狗循环迁 services/agent/call-loop.ts
  "services/agent/call-loop.ts": "tooling/l0/wiring/call-loop.ts",
  "services/agent/events.ts": "tooling/l0/wiring/agent-events.ts",
  "services/agent/registry.ts": "tooling/l0/wiring/agent-registry.ts",
  // agent 域第七块砖（2026-11-15）：平级角色模型调用原语迁 services/agent/peer-calls.ts
  "services/agent/peer-calls.ts": "tooling/l0/wiring/agent-peer-calls.ts",
  // 跨会话只读工具（2026-12-06）：一个 agent 看见别的会话——list/read/wait 三件。
  "services/agent/cross-conv-tools.ts": "tooling/l0/wiring/cross-conv-tools.ts",
  // 工作室认领协议（2026-12-06）：软认领 / 总监强制 / TTL。纯逻辑 + 一个 localStorage 端口。
  "services/agent/conv-claims.ts": "tooling/l0/wiring/conv-claims.ts",
  // 智能体卡片（2026-12-10）：可复用智能体的存储形态（id/name/model/capability/scope/prompt）。
  // 纯解析 + 校验 + 一个 localStorage 端口；工具清单与模型池由接线按需注入，缺失=无法校验而非全拒。
  "services/agent/agent-cards.ts": "tooling/l0/wiring/agent-cards.ts",
  // 智能体汇报链（2026-12-10 阶段 3）：chain → workflow pack 编译 + run_agent_flow 工具。
  // 编译纯函数读 schema 导出的步数/字符集常量（emit 桥到 globalThis）；接线只提供四个 getter。
  "services/agent/agent-flow.ts": "tooling/l0/wiring/agent-flow.ts",
  // 智能体编排图（2026-12-10 阶段 4）：画布坐标 + 边的存储层（cfw_agent_graph_v1）。
  // 纯清洗/投影 + 一个 localStorage 端口；接线只读写原始字符串。
  "services/agent/agent-graph.ts": "tooling/l0/wiring/agent-graph.ts",
  // 跨会话投递队列（2026-12-06）：入队 + 跳数防环 + 回声去重。纯逻辑，无 wiring 需求。
  "services/agent/conv-queue.ts": "tooling/l0/wiring/conv-queue.ts",
  // agent 域第八块砖（2026-11-15）：三个动作的编排（小会/耳语/上台）迁 services/agent/peer-actions.ts
  "services/agent/peer-actions.ts": "tooling/l0/wiring/agent-peer-actions.ts",
  // agent 域第九块砖（2026-11-17）：工具调用内核（注册表 + while 循环）迁 services/agent/agent-kernel.ts
  "services/agent/agent-kernel.ts": "tooling/l0/wiring/agent-kernel.ts",
  // B2 C-3（2026-11-19）：policy 域入 emit 通道 —— 编译器/registry 适配器/tool_search 运行时/模式接线。
  // 依赖靠 emit 的 globalThis 桥 + boot 顺序（tool-policy 在前），跨文件 import 一律改 declare const。
  "services/policy/tool-policy.ts": "tooling/l0/wiring/tool-policy.ts",
  "services/policy/registry-adapter.ts": "tooling/l0/wiring/policy-adapter.ts",
  "services/policy/tool-search.ts": "tooling/l0/wiring/tool-search.ts",
  "services/policy/tool-mode.ts": "tooling/l0/wiring/tool-mode.ts",
  // data 域第一块砖（2026-11-14 深夜）：基座/中性/状态层/角色能力/生成参数/联网
  "services/data/prompt-profile.ts": "tooling/l0/wiring/prompt-profile.ts",
  // data 域第二、三块砖（2026-11-15）：设定集数据层 + /api/chat 流式调用（SSE 单一实现）
  "services/data/lorebook.ts": "tooling/l0/wiring/lorebook.ts",
  "services/data/chat-stream.ts": "tooling/l0/wiring/chat-stream.ts",
  // data 域第四块砖（2026-11-15）：Agent 文件工作区迁 services/data/agent-workspace.ts
  // 2026-11-28 T3-C：存储从 IDB 换到统一 SQLite 三表（现行文件 / 追加版本 / 内容寻址正文），
  // 旧 IDB 只在缺 0003 表的宿主回退并一次性导入后删库；接线层负责三张表的行映射与迁移。
  "services/data/agent-workspace.ts": "tooling/l0/wiring/agent-workspace.ts",
  // 预设数据层统一（2026-11-25）：cfw_prompt_presets_v1 的 load/save/uid/order 唯一实现；save 经
  // 接线层的 onSave 触发 touchSync，修掉 agent 建/改预设漏推云同步的 bug。须先于 tools.js 与
  // prompt-editor.js 加载；桥点 window.presetStore 刻意不带 __ 前缀，冻结契约面保持 137。
  "services/data/presets.ts": "tooling/l0/wiring/presets.ts",
  // Checkpoints (2026-11-17): roleplay/work/sandbox 的通用存档信封与内容寻址 blob；
  // roleplay 适配器与三个 host hook 同批，work/sandbox 适配器后续接。IndexedDB 适配、摘要与
  // 实时 host 在 services/data/checkpoints/ 的 typed 工厂里（deps / idb / host / product）。
  "services/data/checkpoints.ts": "tooling/l0/wiring/checkpoints.ts",
  // data 域第五块砖（2026-11-15）：实时聊天事件通道迁 services/data/chat-realtime.ts
  "services/data/chat-realtime.ts": "tooling/l0/wiring/chat-realtime.ts",
  // data 域第四块砖（2026-11-15）：角色卡数据层 + 角色卡面板（UI 随接线层下发）
  "services/data/character.ts": "tooling/l0/wiring/character.ts",
  // data 域收尾（2026-11-15）：云同步引擎五通道（main blob / cost / exclude / chat / chars）
  "services/data/sync.ts": "tooling/l0/wiring/sync.ts",
  // Shared sync logic (2026-11-17): event diffing and the character conflict merge move out of
  // public/shared/sync/. Both keep their frozen global names; the wirings only publish them.
  "services/sync/chat-events.ts": "tooling/l0/wiring/chat-events.ts",
  "services/sync/char-sync-merge.ts": "tooling/l0/wiring/char-sync-merge.ts",
  // scene domain (2026-11-15): multi-character mode, stage membership and summon-by-name move to
  // services/scene/multi-agent.ts; the group-chat console and the topbar toggle stay in the wiring.
  "services/scene/multi-agent.ts": "tooling/l0/wiring/scene-multi-agent.ts",
  // Topbar mode pill (2026-11-16): the pill text/glyph/tooltip per channel state and the mode a click
  // moves to here; providers/auth reads, localStorage and the DOM in the wiring.
  "services/ui/channel-mode.ts": "tooling/l0/wiring/channel-mode.ts",
  // Composer (2026-11-16): send-button shape, `@` query/insertion, candidate filtering and stepping,
  // keyboard inset and popup placement here; the textarea, popup node, rAF throttle and CSS variable
  // in the wiring.
  "services/ui/composer.ts": "tooling/l0/wiring/composer.ts",
  // Conversation lifecycle (2026-11-15): switch/create/rename/delete, remote apply, the memory-slot
  // cache and the render hand-off here; canonical session ownership, the turn-mirror and turn
  // teardown stay in the engine.
  "services/conv/lifecycle.ts": "tooling/l0/wiring/conv-lifecycle.ts",
  // Autopilot (2026-11-15): mode gate, director prompt, exclusivity snapshot, caps and pacing here;
  // the storage reads, send loop, TTS gate, pause chips and both page globals are the typed
  // factories under services/agent/autopilot/ (deps / state / settings / loop / product).
  "services/agent/autopilot.ts": "tooling/l0/wiring/autopilot.ts",
  // Group chat (2026-11-15): membership diff, name rules and every HTML fragment here;
  // stylesheet, DOM creation, events and the frozen global in the wiring.
  "services/ui/wechat-group.ts": "tooling/l0/wiring/wechat-group.ts",
  // Agent-mode orchestrator (2026-11-15): mode flag, button state, console health, target
  // container, external-settings keys and startup plan here; mounting in the wiring.
  "services/ui/agent-mode-orchestrator.ts": "tooling/l0/wiring/agent-mode-orchestrator.ts",
  // Boot rules batch (2026-11-15): startup scripts keep DOM wiring here; pure decisions
  // (effort aliases, sync status, greeting, nav category, collapse state) live in services.
  "services/ui/think-level-map.ts": "tooling/l0/wiring/think-level-map.ts",
  "services/ui/sync-indicator.ts": "tooling/l0/wiring/sync-indicator.ts",
  "services/ui/welcome-greeting.ts": "tooling/l0/wiring/welcome-greeting.ts",
  // 2026-12-06 删除 services/ui/settings-nav-init.ts → wiring/settings-nav-init.ts 这条接线。
  // 它与 services/ui/settings/page.ts 的 initCatNav 是同一件事的两套实现：各自绑 .scn-item
  // 的点击、各自写 cfw_settings_cat_v1、各自复位滚动，于是 #settingsBtn 上挂着五个监听。
  // 被删的这套没有 devOnly / voice 门控，只有「当前 tab 不可见就跳首个可见」与「切分类回顶部」；
  // 这两个行为已并入 initCatNav（见该函数里 revalidateOnOpen 的注释）。
  "services/ui/sidebar-collapse.ts": "tooling/l0/wiring/sidebar-collapse.ts",
  // Cost log card (2026-11-16): bucket folding, the four windows and both HTML fragments here; the
  // slot mount, the three buttons and the facade/localStorage reads in the wiring.
  "services/ui/cost-log.ts": "tooling/l0/wiring/cost-log.ts",
  // Reply pacing (2026-11-16): the debounce timing and the group answer plan here, the timers, the
  // typing row and the storage reads in the wiring.
  "services/ui/pacing.ts": "tooling/l0/wiring/pacing.ts",
  // Thinking policy (2026-11-16): table compilation, request fields and menu rows here; the toggle
  // button, the popup and the channel lookups in the wiring.
  "services/ui/think-control.ts": "tooling/l0/wiring/think-control.ts",
  // Read/search windowing (2026-11-17): slicing, glob translation, literal/regex search and output
  // budgeting here; the wiring only publishes the frozen port for the workspace adapter.
  "services/agent/text-search.ts": "tooling/l0/wiring/text-search.ts",
  // File export boundary (2026-11-17): shell-vs-browser decision, result shapes and the base64 split
  // here; the Tauri probe, the Blob/anchor lifetime and the frozen global in the wiring.
  "services/save-file.ts": "tooling/l0/wiring/save-file.ts",
  // Local-exec tools (2026-11-17): the four tool descriptors, request shapes and setup hint here;
  // localStorage, fetch and the desktop probe in the wiring. The published tool-group object keeps
  // its frozen name and three members.
  "services/local/local-exec-tools.ts": "tooling/l0/wiring/local-exec-tools.ts",
  // Remote desk (2026-11-17): the sixteen tool descriptions, the clamps and every result string here;
  // the gate storage, the Web/desktop split, both deadlines and the image hooks are the typed
  // factories under services/local/pc-tools/ (deps / gate / transport / image / product).
  "services/local/pc-tools.ts": "tooling/l0/wiring/pc-tools.ts",
  // Remote-PC settings card (2026-11-17): card markup, placement, the health/status line, failure
  // copy and the three toggle plans here; localStorage, fetch, the shell probe and the listeners in
  // the wiring.
  "services/local/pc-settings-card.ts": "tooling/l0/wiring/pc-settings-card.ts",
  // Content-canvas tools (2026-11-17): the five tool texts, their size caps and result wording
  // here; the facade lookup and the group bridge in the wiring.
  "services/ui/stage-tools.ts": "tooling/l0/wiring/stage-tools.ts",
  // Local service card (2026-11-17): row markup, the list rule and the action plan here; the shell
  // probe, the invoke port, the status line and the mount in the wiring.
  "services/local/service-manager.ts": "tooling/l0/wiring/service-manager.ts",
  // Top-bar billing button (2026-11-17): the mode gate, both amount spellings, the card markup and the
  // placement arithmetic here; the two elements, the listeners and the facade reads in the wiring.
  "services/ui/topbar-cost.ts": "tooling/l0/wiring/topbar-cost.ts",
  // Agent tool kit (2026-11-21): the tool bodies, their permission gates and the reach transports
  // live here; storage, fetch, DOM and the frozen global names stay in the wirings. skills.ts owns
  // the catalogue, the SKILL.md parser and the enable flags — the settings card it renders stays in
  // the wiring, which calls back through onChange().
  "services/agent/source-tools.ts": "tooling/l0/wiring/source-tools.ts",
  "services/agent/reach.ts": "tooling/l0/wiring/agent-reach.ts",
  "services/agent/ambient-tools.ts": "tooling/l0/wiring/ambient-tools.ts",
  "services/agent/env-context.ts": "tooling/l0/wiring/env-context.ts",
  "services/agent/skills.ts": "tooling/l0/wiring/skills.ts",
  // Skill-package import (2026-11-24): path/size/conflict gates here, the store and the lazily
  // loaded ZIP reader arrive as per-call ports; the facade keeps its frozen name in the wiring.
  "services/agent/skills-import.ts": "tooling/l0/wiring/skills-import.ts",
  // B7 workflow (2026-11-24): schema validation and the step machine move to services; the runner
  // takes the schema as an injected port, and both frozen names stay mounted in the bindings.
  "services/agent/workflow-schema.ts": "tooling/l0/wiring/workflow-schema.ts",
  "services/agent/workflow-runner.ts": "tooling/l0/wiring/workflow-runner.ts",
  "services/agent/job-tools.ts": "tooling/l0/wiring/job-tools.ts",
  "services/agent/council-tools.ts": "tooling/l0/wiring/council-tools.ts",
  "services/agent/trace.ts": "tooling/l0/wiring/agent-trace.ts",
  // Desktop tool set (2026-11-21): the local_* tools, their descriptions and the working-directory
  // gate here; the Tauri invoke is resolved per call in the wiring, because the shell may inject
  // `__TAURI__` after this script runs and registration happens when the registry is built.
  "services/agent/agent-local-tools.ts": "tooling/l0/wiring/agent-local-tools.ts",
  // Sub-agent delegation (2026-11-21): the recursion ceiling, the child's least-privilege profile,
  // the event pair and the error normalisation here. It used to be 70 lines inside tools.js; it is
  // still a tool the agent chooses to call, which is why it sits under tools/ rather than in the
  // multi-agent domain — a peer is a role card, this is a worker the agent spins up itself.
  "services/tools/agent/subagent/index.ts": "tooling/l0/wiring/tool-subagent.ts",
  // Image tools (2026-11-21): the generation call and its hard 150s ceiling. A tool that never
  // returns hangs the whole loop and leaves the bubble spinning, so the race lives in the service
  // rather than in the tool body where it used to be copy-pasteable away.
  "services/tools/agent/image/index.ts": "tooling/l0/wiring/tool-image.ts",
  // Cost and speech (2026-11-21): both are answer-shape problems — which book a number belongs to,
  // and whether absent speech is a failure. Both used to be decided inside a tool body.
  "services/tools/agent/cost/index.ts": "tooling/l0/wiring/tool-cost.ts",
  "services/tools/agent/speak/index.ts": "tooling/l0/wiring/tool-speak.ts",
  // Skill and choice chips (2026-11-21): both are contracts about *refusal* — "exists but not
  // enabled" must not be read as "try harder", and an empty chip list is a refusal, not a render.
  "services/tools/agent/skill/index.ts": "tooling/l0/wiring/tool-skill.ts",
  "services/tools/agent/choices/index.ts": "tooling/l0/wiring/tool-choices.ts",
  // Character tools (2026-11-21): the only writer of persistent relationship state, and the reason
  // `delta` and `value` are both in the result — the store clamps, so echoing the request would
  // report a change that did not happen.
  "services/tools/agent/character/index.ts": "tooling/l0/wiring/tool-character.ts",
  // Data-facade tools (2026-11-25): character-card / lorebook / preset CRUD, merge rules and error
  // strings here; the tools bundle passes the three stores, the active-id read and the event bridge.
  "services/tools/agent/cards/index.ts": "tooling/l0/wiring/tool-cards.ts",
  // History archive search (T3-D, 2026-11-28): query clamp, conv scoping and hit clipping here;
  // the tools bundle passes the DbPort search and the active-conversation lookup.
  "services/tools/agent/history/index.ts": "tooling/l0/wiring/tool-history.ts",
  // Theme tool (2026-11-25): style whitelist, scheme literals and empty-patch rejection here; the
  // tools bundle passes the theme facade.
  "services/tools/agent/theme/index.ts": "tooling/l0/wiring/tool-theme.ts",
  // Tools bundle shell (2026-11-25): the core/full/char/sub allow-lists, the multi-agent gate keys
  // and its predicate here; every tool schema and the DOM-bound tools live in the wiring.
  "services/tools/agent/tools.ts": "tooling/l0/wiring/tools.ts",
  // Video story relay (2026-11-25): the 1-5 segment cap, tail-frame relay, Gitee key fallback and
  // the per-segment fetch/poll live in services/tools/agent/video. The tools bundle injects every
  // host input (document, storage, image channels, fetch, onEvent and the DOM factories), so the
  // wiring only bridges the factory name for that caller.
  "services/tools/agent/video/index.ts": "tooling/l0/wiring/tool-video.ts",
  // Local speech (2026-11-21): tag stripping, sentence splitting and the emphasis/parenthetical
  // filters here; the Rust config, the port probe, synthesis and the playback queue stay in the
  // wiring, because all four are IO against the desktop shell.
  "services/media/tts-text.ts": "tooling/l0/wiring/tts.ts",
  // Cloud speech (2026-11-25): config keys, voice whitelist and text chunking here; the /api/tts
  // fetch, Audio playback queue and frozen global stay in the wiring so this stays a pure decision.
  "services/media/cloud-tts.ts": "tooling/l0/wiring/cloud-tts.ts",
  // Feedback surface (2026-11-21): the toast stack and the modal state machine here; the document
  // port, the stylesheet and the frozen global stay in the wiring.
  "services/ui/feedback.ts": "tooling/l0/wiring/feedback.ts",
  // Sandbox views (2026-11-27): URL construction, seed/body/auto validation, page descriptors,
  // the unconfigured/mobile/cross-origin guidance here; localStorage and location.origin in the
  // wiring. The service never imports the AGPL sandbox: it only knows the two public demo paths.
  "services/sandbox/views.ts": "tooling/l0/wiring/sandbox-views.ts",
  // Panel (2026-11-21): the mode/view/tab state machine, width clamping, persisted record and the
  // frame contract here; the bar, the drag handles, the two menus and the detached window stay in
  // the wirings. 2026-11-26: tab identity/persistence moved to tab-state — it loads before the frame
  // and the host, because both read `panelTabs`.
  "services/panel/tab-state.ts": "tooling/l0/wiring/tab-state.ts",
  "services/panel/panel-frame.ts": "tooling/l0/wiring/panel-frame.ts",
  "services/panel/panel-host.ts": "tooling/l0/wiring/panel-host.ts",
  // External plugins (2026-12-05): the loader mounts a package fetched at runtime through the
  // runtime host; the channel bridge turns a plugin's declarative channel into a normal
  // `custom:` provider, so chat/model-fetch/sync/pricing need no new path. Loaded after the
  // runtime kernel and providersSvc: both are read once at mount, and the loader must not sit in
  // the parser-blocking boot line (its own boot waits for DOMContentLoaded).
  "services/plugin/channels.ts": "tooling/l0/wiring/plugin-channels.ts",
  "services/plugin/loader.ts": "tooling/l0/wiring/plugin-host.ts",
};

/**
 * Core services (`core/*.ts`) write their browser product into `public/shared/core/`, not
 * `public/services/` — same emit path, different output root. The hand-written twins these
 * replace are why core upgrades used to need four manual syncs; the products are generated by
 * `prepare.mjs` and never tracked, and `--check` skips on Node 20 without a strip API.
 */
export const CORE_WIRINGS = {
  "core/host-api.compat.ts": "tooling/l0/wiring/host-api-compat.ts",
  "core/slot-registry.ts": "tooling/l0/wiring/slot-registry.ts",
  // External plugins (2026-12-05): the capability-id universe and the trust gate plugin loading
  // consults. Both are pure tables/functions, so the browser runs the same admission judgement the
  // build did — there is no second, weaker copy of the rules.
  "core/capability.ts": "tooling/l0/wiring/capability.ts",
  // DSH client half (2026-12-05): the browser-side seam — module loader + slots + locale, the
  // slot-name → page-anchor mapping, and the one-key boot that mounts whichever packages have a
  // browser half. Three files because each has a different owner: protocol, layout, startup.
  "services/plugin/dsh-client-mount.ts": "tooling/l0/wiring/dsh-client-mount.ts",
  "services/plugin/dsh-client-boot.ts": "tooling/l0/wiring/dsh-client-boot.ts",
  // DSH plugin tool bridge (2026-12-06): the page-side half that turns the Node host's tool list
  // into page tools and forwards calls back over HTTP. Its own artifact, not a fragment of
  // services/chat/app.ts — that slice runs 21 lines under its ratchet, and this is transport code,
  // not chat-domain glue. The turn reads `window.pluginTools` exactly like toolRuntimeSvc.
  "services/plugin/plugin-tools.ts": "tooling/l0/wiring/plugin-tools.ts",
  "core/trust-gate.ts": "tooling/l0/wiring/trust-gate.ts",
  // Unified storage port (T2): the DbPort contract + wire codec (the wire format belongs to this
  // seam, which is why `db.ts` stays in core/ and not in lib/), plus the runtime kernel's first
  // boot consumer (the facade provides `db` into a root context).
  "core/db.ts": "tooling/l0/wiring/db-core.ts",
  "core/runtime.ts": "tooling/l0/wiring/runtime.ts",
  // Runtime manifest (T4-C 2026-11-28): profile/capabilities/limits parser, capability registry,
  // provider-starting kernel and first-connect planning; the browser host — the web provider set, the
  // /api/runtime fetch, the boot subscription and the `runtimeManifest` facade — is the typed
  // factory set under core/runtime-manifest/. Loads after the storage block so `dbSvc` already exists
  // when it boots.
  "core/runtime-manifest.ts": "tooling/l0/wiring/runtime-manifest.ts",
};

/**
 * `lib/` services (2026-11-28 boundary split): browser-safe pure algorithms and codecs, emitted into
 * `public/shared/lib/`. They sit under `core/` no longer because they are not contracts — the rule
 * table lives in `lib/README.md`, and the split is what makes "services may call lib, lib may not
 * call services" checkable at a glance.
 *
 * i18n moved here with the split: `lib/i18n.ts` → `/shared/lib/i18n.js`; the dictionary stays a
 * separate data file under `/shared/core/i18n-dict.js` (lazy-loaded only for the English UI).
 */
export const LIB_WIRINGS = {
  // Shared floor: the escaper and the ZIP reader were the last hand-written twins under
  // public/shared/core/. The ZIP pair is loaded on demand (backup card / DOCX extraction / skill-pack
  // import), the escaper at boot (every renderer reads window.escapeSvc).
  "lib/escape.ts": "tooling/l0/wiring/escape.ts",
  "lib/zip-read.ts": "tooling/l0/wiring/zip-read.ts",
  // Translation engine (i18n v2, 2026-11-26): catalog keys + legacy whole-string dictionary.
  "lib/i18n.ts": "tooling/l0/wiring/i18n.ts",
  // Backup writer (T3-E): the mirror of the reader — deflate-raw via CompressionStream plus a
  // self-computed CRC32. Loaded on demand by the backup card, not at boot (same posture as the
  // reader), so the pairing stays "writer ↔ reader, nothing else".
  "lib/zip-write.ts": "tooling/l0/wiring/zip-write.ts",
  // Search SQL builder: surface + scope + q → one statement, its bindings and the mode that picked
  // it. Boot-critical (the HTTP/Tauri adapters read `window.dbSearchSql` to agree with the server).
  "lib/db-search.ts": "tooling/l0/wiring/db-search.ts",
  // DOM primitives (2026-11-30, view-layer debt round): explicit nodes (`el`), a template that
  // escapes every interpolation (`html`), a static-only parser (`htmlRaw`) and the replace/clear
  // pair that retires `innerHTML =`. Boot-critical: every view renderer reads `window.domSvc`, so
  // the row sits right after /shared/lib/escape.js — the escaper it delegates to.
  "lib/dom.ts": "tooling/l0/wiring/dom.ts",
};

/**
 * Fixed-URL shell/runtime sources (2026-11-30, third debt round). These three shipped as hand-written
 * public/ .js files because their URL — not their contents — is the contract:
 *
 *   · service-worker.ts  → /service-worker.js; the registration path *is* the scope, and esbuild
 *     would emit the script under a different URL, deleting the SW semantics outright;
 *   · sw-register.ts     → /js/text/boot/sw-register.js; core/slot-registry.ts lists it as the
 *     externalized boot slot, and scripts.json loads it at position 9;
 *   · stage-call-client.ts → /shared/panel/stage-call-client.js; cross-origin pages <script src>
 *     this exact URL, and services/panel/panel-frame.ts injects a byte-equivalent copy.
 *
 * They cannot enter a bundle, but they can enter the type system. The product is the stripped source
 * itself — no wiring file and no IIFE wrapper, because a worker/pre-boot fragment/third-party glue
 * script is a classic script by definition. The map is source → artifact (repo-relative) here rather
 * than derived from the source path: these products live outside the source tree.
 */
export const PLAIN_SOURCES = {
  "tooling/shell/service-worker.ts": "public/service-worker.js",
  "tooling/shell/sw-register.ts": "public/js/text/boot/sw-register.js",
  "tooling/shell/stage-call-client.ts": "public/shared/panel/stage-call-client.js",
};

/** 拆分源登记：宿主 TS → 有序源片段（不含宿主自身）。命中的宿主按「宿主 + 片段」顺序拼进同一个
 * 剥离体，再接接线文件——产物仍是一个 IIFE、一个 artifact、一份出域名单（只桥宿主的值导出，
 * 片段的 export 前缀同样被剥成普通声明，留在 IIFE 闭包内）。这是 WIRING_PARTS（接线拆片段）的
 * 源层对应物：大件服务把「各自独立的子工厂 TS」物理拆文件防回填巨体，出域面零变化。
 *
 * 拼接语义（SOURCE_PARTS 约束，违反即产物 SyntaxError、语法门抓）：
 *   · 片段之间互不 import：运行期它们同处一个 IIFE 作用域，直接按名字引用；
 *   · 片段对宿主与彼此的**类型**依赖一律 `import type { ... } from "./<基名>"`——剥离器整行擦除；
 *   · 剥离器不擦值 import，所以发射时剥掉「指向拼接集内模块」的单行值 import 行（宿主对片段的
 *     import 也照此剥）；多行 import 剥不掉会带着 import 语句进产物，装载即 SyntaxError。
 *     片段可以放在宿主的子目录里：宿主写 `./<目录>/<基名>`、片段彼此写 `./<基名>`，两种拼写都认；
 *   · check-types 走真模块解析，照常逐文件检查；tsconfig include 的 services/** 已覆盖片段。
 */
export const SOURCE_PARTS = {
  // Chat appearance (2026-12-06): the typography constants (font-size range, family length cap,
  // text-effect whitelist) are a fragment of this artifact, not a third one. Two artifacts would
  // mean two boot entries and two snapshots of the same numbers — exactly the drift this change
  // removes. The fragment's exports are stripped to plain declarations inside this IIFE.
  "services/ui/chat-appearance.ts": [
    "services/ui/chat-appearance-rules.ts",
  ],
  // DSH client mount (2026-12-05): the React loader is a fragment of the mount, not a separate
  // artifact. They are one concern — "get React in place, then run the entry" — and splitting them
  // into two classic scripts would mean two boot-line entries plus a window contract between them
  // for no benefit. The fragment's exports are stripped to plain declarations and stay inside the
  // mount's IIFE; the mount refers to them by name.
  // The client half's three modules travel as ONE artifact. They are a single concern (mount a DSH
  // client plugin) split into files for readability; emitting them separately would mean three boot
  // -line entries plus a window contract between them, and every cross-module value import would
  // leave a `.ts` specifier in the classic artifact. The stripper removes imports that point inside
  // the set, so the fragments share one IIFE scope and refer to each other by name.
  "services/plugin/dsh-client-mount.ts": [
    "services/plugin/dsh-client-host.ts",
    "services/plugin/dsh-react-loader.ts",
  ],
  // The boot orchestrator and the slot mapping travel together for the same reason: the mapping is
  // pure data plus a placement walk that nothing else reads, and separating them would add a window
  // contract for a 200-line table.
  "services/plugin/dsh-client-boot.ts": [
    "services/plugin/dsh-slot-hosts.ts",
  ],
  // Chat engine: the host is assembly only; the seven domain factories live beside it. The value
  // imports between them are stripped the same way as sync's fragments, and the adapter in
  // tooling/l0/wiring/app.ts stays the only window reader.
  "services/chat/app.ts": [
    "services/chat/app/deps.ts",
    "services/chat/app/state.ts",
    "services/chat/app/core.ts",
    "services/chat/app/turn.ts",
    "services/chat/app/ui.ts",
    "services/chat/app/agent.ts",
    "services/chat/app/model-pick.ts",
    "services/chat/app/send.ts",
    "services/chat/app/relay.ts",
    "services/chat/app/input.ts",
  ],
  // Settings panel: the page shell and the per-domain card factories. The host keeps the page rules
  // and the assembly; every card module takes the SettingsDeps object.
  "services/ui/settings.ts": [
    // 2026-12-06：排版常量权威（字号区间/字体上限/特效白名单）作为片段拼进来。
    // 为什么必须拼而不是「各自 import」：本发射器只剥 import type，值 import 会被原样带进
    // classic 产物（装载即 SyntaxError）；拼接集内的值依赖靠「同作用域按名字引用」解决，
    // 所以权威必须物理进入这两处拼接集（settings.ts 与 chat-appearance.ts），不能当成
    // 第三个独立 artifact —— 那会多一个 boot 清单项，且两者各自持有一份快照。
    "services/ui/chat-appearance-rules.ts",
    "services/ui/settings-panel-tools.ts",
    "services/ui/settings/deps.ts",
    // DeepSeek preset readiness: one shared scan of providersSvc.channels() for the cloud voice
    // card and the kit card. Part of this concatenation set (not its own artifact) so both card
    // modules call the same function through the shared IIFE scope.
    "services/ui/settings/deepseek-ready.ts",
    "services/ui/settings/page.ts",
    "services/ui/settings/appearance.ts",
    "services/ui/settings/base.ts",
    "services/ui/settings/chat.ts",
    "services/ui/settings/agent.ts",
    "services/ui/settings/models.ts",
    "services/ui/settings/sync.ts",
    "services/ui/settings/images.ts",
  ],
  // Developer console: the capture/persistence engine stays in the host (its exported names are the
  // bridge the tests read), every browser side effect lives one directory down. The adapter in
  // tooling/l0/wiring/dev.ts stays the only window reader.
  "services/dev/console.ts": [
    "services/dev/console/deps.ts",
    "services/dev/console/values.ts",
    "services/dev/console/state.ts",
    "services/dev/console/handle.ts",
    "services/dev/console/io.ts",
    "services/dev/console/panel.ts",
    "services/dev/console/hud.ts",
    "services/dev/console/export.ts",
    "services/dev/console/fetch.ts",
    "services/dev/console/tools.ts",
    "services/dev/console/badge.ts",
    "services/dev/console/card.ts",
  ],
  // Chat attachments: the pending state machine stays in the host (its exported names are the
  // bridge); the SQLite/IndexedDB storage, the lightbox gestures, the chip/card/strip DOM and the
  // frozen facade live one directory down. The adapter stays the only window reader.
  "services/ui/attachments.ts": [
    "services/ui/attachments/deps.ts",
    "services/ui/attachments/values.ts",
    "services/ui/attachments/storage.ts",
    "services/ui/attachments/render.ts",
    "services/ui/attachments/lightbox.ts",
    "services/ui/attachments/facade.ts",
  ],
  // Prompt editor: the host keeps the frozen `pe*` bridge (one declaration per public rule) and the
  // mount; the rules themselves — preset rows, preset import, card mapping, PNG cards, world rows and
  // the report — are their own six fragments, and the modal shell, the three panes, the exporters and
  // the library client follow. The adapter in tooling/l0/wiring/prompt-editor.ts stays the only
  // window reader.
  "services/ui/prompt-editor.ts": [
    "services/ui/prompt-editor/deps.ts",
    "services/ui/prompt-editor/values.ts",
    "services/ui/prompt-editor/state.ts",
    "services/ui/prompt-editor/ui.ts",
    "services/ui/prompt-editor/preset-rules.ts",
    "services/ui/prompt-editor/preset-import.ts",
    "services/ui/prompt-editor/cards.ts",
    "services/ui/prompt-editor/png.ts",
    "services/ui/prompt-editor/world.ts",
    "services/ui/prompt-editor/report.ts",
    "services/ui/prompt-editor/presets.ts",
    "services/ui/prompt-editor/export.ts",
    "services/ui/prompt-editor/library.ts",
    "services/ui/prompt-editor/shell.ts",
    "services/ui/prompt-editor/preset-pane.ts",
    "services/ui/prompt-editor/character-pane.ts",
    "services/ui/prompt-editor/world-pane.ts",
  ],
  // Agent control console: the host keeps the frozen `ac*` bridge (one declaration per public
  // rule) and the mount; deps is the only platform reader, then the state, the icons/tabs, the pure
  // projections, the shared fields, the modal shell and the three surviving panes. The adapter in
  // tooling/l0/wiring/agent-control.ts stays the only window reader.
  "services/ui/agent-control.ts": [
    "services/ui/agent-control/deps.ts",
    "services/ui/agent-control/state.ts",
    "services/ui/agent-control/ui.ts",
    "services/ui/agent-control/rules.ts",
    "services/ui/agent-control/fields.ts",
    "services/ui/agent-control/shell.ts",
    // 2026-12-12: 工作会话 folded into 智能体 and 工作室协作 into 编排图; the two retired panes
    // (work-pane / studio-pane) are gone, and the flow pane now owns the chain/director/claims.
    "services/ui/agent-control/character-pane.ts",
    "services/ui/agent-control/agents-pane.ts",
    // The canvas: flow-pane imports the pure canvas factory by value, so the canvas has to be
    // concatenated BEFORE the pane (parts share one IIFE scope; emit strips the matching imports).
    "services/ui/agent-control/flow-canvas.ts",
    "services/ui/agent-control/flow-pane.ts",
  ],
  "services/data/sync.ts": [
    "services/data/sync-context.ts",
    "services/data/sync-upload.ts",
    "services/data/sync-cost.ts",
    "services/data/sync-exclude.ts",
    "services/data/sync-merge.ts",
    "services/data/sync-conflict.ts",
    "services/data/sync-tombstone.ts",
    "services/data/sync-chat.ts",
    "services/data/sync-chars.ts",
    "services/data/sync-lifecycle.ts",
    // The browser half of the channel (2026-11-30): appended after the ten business fragments so
    // the existing order and the createSync assembly are untouched. platform.ts owns the five
    // platform ports, patch.ts the reversible side effects, product.ts the frozen facade and
    // deps.ts the one page read.
    "services/data/sync/deps.ts",
    "services/data/sync/platform.ts",
    "services/data/sync/patch.ts",
    "services/data/sync/product.ts",
  ],
  // Tools bundle: the host is pure assembly; the page ports and the seven domain factories live one
  // directory down. Same product, same IIFE — `OwnChatTools` is still the only page name.
  "services/tools/agent/tools.ts": [
    "services/tools/agent/tools/deps.ts",
    "services/tools/agent/tools/image.ts",
    "services/tools/agent/tools/character.ts",
    "services/tools/agent/tools/agent.ts",
    "services/tools/agent/tools/data.ts",
    "services/tools/agent/tools/settings.ts",
    "services/tools/agent/tools/misc.ts",
    "services/tools/agent/tools/video.ts",
  ],
  // Scene product: the engine host keeps membership/mode/name matching; the page half (topbar
  // toggle, group-chat console, peer roster) is a typed factory pair. deps.ts is the adapter's other
  // half — the one file that reads the sibling facades and localStorage.
  "services/scene/multi-agent.ts": [
    "services/scene/multi-agent/deps.ts",
    "services/scene/multi-agent/panel.ts",
    "services/scene/multi-agent/product.ts",
  ],
  // Agent console: the plan stays in the host; the apply loop and the stylesheet are factories.
  // deps.ts is the only document/window reader in the slice.
  "services/ui/agent-console.ts": [
    "services/ui/agent-console/deps.ts",
    "services/ui/agent-console/styles.ts",
    "services/ui/agent-console/console.ts",
  ],
  // Backup product: the host is assembly only; the table list, the untrusted-JSON bridges, the
  // paged dump / bounded insert layer, the ZIP+manifest validation, the export and import phases
  // live one directory down, beside the binary save exit, the facade and the settings card.
  // deps.ts is still the only platform reader in the slice.
  "services/data/backup.ts": [
    "services/data/backup/types.ts",
    "services/data/backup/tables.ts",
    "services/data/backup/values.ts",
    "services/data/backup/dump.ts",
    "services/data/backup/archive.ts",
    "services/data/backup/export.ts",
    "services/data/backup/import.ts",
    "services/data/backup/deps.ts",
    "services/data/backup/facade.ts",
    "services/data/backup/card.ts",
    "services/data/backup/product.ts",
  ],
  // Chat-area interactions: the rules stay in the host; the welcome patch, row buttons and scroll
  // listener are factories, and deps.ts routes every frozen contract through hostApi.
  "services/ui/chat-ux.ts": [
    "services/ui/chat-ux/deps.ts",
    "services/ui/chat-ux/welcome.ts",
    "services/ui/chat-ux/buttons.ts",
    "services/ui/chat-ux/scroll.ts",
    "services/ui/chat-ux/product.ts",
  ],
  // Status panel: the formatting / window lookup / snapshot / section HTML stay in the host; the
  // stylesheet, the context port and the mount+refresh runtime are typed factories one directory
  // down. deps.ts is the only document/storage/service reader in the slice, and the adapter is the
  // single `initStatusPanel()` call.
  "services/ui/status-panel.ts": [
    "services/ui/status-panel/deps.ts",
    "services/ui/status-panel/styles.ts",
    "services/ui/status-panel/context.ts",
    "services/ui/status-panel/render.ts",
    "services/ui/status-panel/product.ts",
  ],
  // Choice chips: the parser/normalizer/scan gate stay in the host; the stylesheet, the panel and
  // send chain, the bubble strip + observer loop and the facade are typed factories one directory
  // down. deps.ts is the only document/timer/appSvc reader in the slice.
  "services/ui/choices.ts": [
    "services/ui/choices/deps.ts",
    "services/ui/choices/styles.ts",
    "services/ui/choices/panel.ts",
    "services/ui/choices/scan.ts",
    "services/ui/choices/product.ts",
  ],
  // Message list: the spacer/near-bottom/tool-turn/row-decision rules stay in the host; the scroll
  // port, the row factory, the session restore loop and the `create(host)` assembly are typed
  // factories one directory down. deps.ts is the only document/layout/contract reader in the slice.
  // Bot avatar (2026-12-11): one original SVG + spring rules, assembled into the service the
  // row factory / typing row / image bubbles all reach through hostApi.
  "services/ui/bot-avatar.ts": [
    "services/ui/bot-avatar/deps.ts",
    "services/ui/bot-avatar/markup.ts",
    "services/ui/bot-avatar/rules.ts",
    "services/ui/bot-avatar/product.ts",
  ],
  "services/ui/message-list.ts": [
    "services/ui/message-list/deps.ts",
    "services/ui/message-list/scroll.ts",
    "services/ui/message-list/rows.ts",
    "services/ui/message-list/render.ts",
    "services/ui/message-list/product.ts",
  ],
  // Chat photos in text: the marker/Gate/prompt rules stay in the host; the settings+counters, the
  // photo bubble, the resolve/expand/send chain and the settings card are typed factories one
  // directory down. deps.ts is the only storage/sibling-service/card-shell reader in the slice.
  "services/image/chat-text.ts": [
    "services/image/chat-text/deps.ts",
    "services/image/chat-text/settings.ts",
    "services/image/chat-text/bubble.ts",
    "services/image/chat-text/send.ts",
    "services/image/chat-text/card.ts",
    "services/image/chat-text/product.ts",
  ],
  // Conversation list: the gates and the row copy stay in the host; the stylesheet, the state, the
  // sidebar mount and the row/menu/rename DOM are typed factories one directory down. deps.ts is the
  // only app-facade/storage/viewport reader in the slice.
  "services/ui/conv-list.ts": [
    "services/ui/conv-list/deps.ts",
    "services/ui/conv-list/styles.ts",
    "services/ui/conv-list/state.ts",
    "services/ui/conv-list/mount.ts",
    "services/ui/conv-list/rows.ts",
    "services/ui/conv-list/product.ts",
  ],
  // Chat extras: the file/quota/preview decisions stay in the host; the paperclip, the conflict
  // modal and the boot retry are typed factories one directory down. deps.ts is the only
  // attachment/feedback/sync/reader reader in the slice; the product stays private.
  "services/ui/chat-extras.ts": [
    "services/ui/chat-extras/deps.ts",
    "services/ui/chat-extras/files.ts",
    "services/ui/chat-extras/conflict.ts",
    "services/ui/chat-extras/product.ts",
  ],
  // Group chat: the diff/name/predicate/markup rules stay in the host; the stylesheet, the
  // lifecycle, the builder and the sticky header are typed factories one directory down. deps.ts is
  // the only character/multi/fishbowl/document reader in the slice; there is no frozen facade.
  "services/ui/wechat-group.ts": [
    "services/ui/wechat-group/deps.ts",
    "services/ui/wechat-group/styles.ts",
    "services/ui/wechat-group/group.ts",
    "services/ui/wechat-group/builder.ts",
    "services/ui/wechat-group/header.ts",
    "services/ui/wechat-group/product.ts",
  ],
  // Image workshop: the host keeps the request rules and the assembly; the shell, both forms, the
  // output list and the two runs are typed factories one directory down. The adapter publishes the
  // same five-name `window.imageStudioSvc` the old 496-line script did.
  // Composer: the host keeps the pure input rules and the `create(host)` assembly; the send button,
  // the keyboard inset, the `@` popup and the voice session are typed factories one directory down.
  "services/ui/composer.ts": [
    "services/ui/composer/deps.ts",
    "services/ui/composer/send-button.ts",
    "services/ui/composer/keyboard.ts",
    "services/ui/composer/mention.ts",
    "services/ui/composer/phone.ts",
    "services/ui/composer/voice.ts",
  ],
  // Agent process panel: the host keeps the rules and the assembly; the stylesheet, the glyphs, the
  // build units, the panel shell and the live controller are typed factories one directory down.
  "services/agent/steps.ts": [
    "services/agent/steps/deps.ts",
    "services/agent/steps/css.ts",
    "services/agent/steps/icons.ts",
    "services/agent/steps/cards.ts",
    "services/agent/steps/panel.ts",
    "services/agent/steps/live.ts",
  ],
  // Agent file workspace: the host keeps the data layer and the assembly; the storage trio, the
  // legacy IndexedDB adapter, the one-time import, the backend choice and the disk export are typed
  // factories one directory down. The adapter publishes the same `__agentWorkspace` shape.
  // Agent file workspace: the host keeps the frozen helper surface (recOf / arrOf / normPath /
  // fileKey), the product assembly and the diagnostics; one directory down are the port types, the
  // row coercion, the append-only history, the current-file operations and the six model tools,
  // followed by the browser half (state / IDB fallback / SQL stores / legacy import / backend
  // choice / platform ports).
  "services/data/agent-workspace.ts": [
    "services/data/agent-workspace/types.ts",
    "services/data/agent-workspace/values.ts",
    "services/data/agent-workspace/history.ts",
    "services/data/agent-workspace/files.ts",
    "services/data/agent-workspace/tools.ts",
    "services/data/agent-workspace/deps.ts",
    "services/data/agent-workspace/state.ts",
    "services/data/agent-workspace/idb.ts",
    "services/data/agent-workspace/sql.ts",
    "services/data/agent-workspace/migrate.ts",
    "services/data/agent-workspace/backend.ts",
    "services/data/agent-workspace/platform.ts",
  ],
  // Shared image pipeline: the host keeps the pure request rules (endpoints, credentials, ComfyUI
  // graphs, unwrapping, polling decision, base-image table); the six typed factories under
  // services/image/common/ do the network, canvas, FileReader and storage work. The adapter is the
  // same three lines the old 335-line classic script ended with.
  "services/image/common.ts": [
    "services/image/common/deps.ts",
    "services/image/common/credentials.ts",
    "services/image/common/transport.ts",
    "services/image/common/generate.ts",
    "services/image/common/base-image.ts",
    "services/image/common/facade.ts",
  ],
  // One-click generation: the host keeps the prompt rules and the SSE parser; the ports, the scene
  // read, the markup, the actions and the mount are typed factories one directory down. The adapter
  // is the old script's two-line boot gate.
  "services/image/quickgen.ts": [
    "services/image/quickgen/deps.ts",
    "services/image/quickgen/state.ts",
    "services/image/quickgen/scene.ts",
    "services/image/quickgen/engine.ts",
    "services/image/quickgen/markup.ts",
    "services/image/quickgen/actions.ts",
    "services/image/quickgen/panel.ts",
  ],
  // Channel card: the host keeps the labels, the draft rules and the probe shape; the markup and the
  // panel are typed factories one directory down. The adapter keeps the dataset boot gate and the
  // settings event, and nothing else.
  "services/image/channels-ui.ts": [
    "services/image/channels-ui/deps.ts",
    "services/image/channels-ui/markup.ts",
    "services/image/channels-ui/panel.ts",
  ],
  // Workshop gallery: the host keeps the metadata rules; the localStorage/IndexedDB store, the
  // workshop tab and the five-member product are typed factories one directory down.
  "services/image/gallery.ts": [
    "services/image/gallery/deps.ts",
    "services/image/gallery/store.ts",
    "services/image/gallery/view.ts",
    "services/image/gallery/facade.ts",
  ],
  // Local album: the host keeps the capture policy; the IndexedDB store, the fetch wrapper and the
  // modal are typed factories one directory down. The adapter publishes the same five members.
  "services/image/album.ts": [
    "services/image/album/deps.ts",
    "services/image/album/store.ts",
    "services/image/album/capture.ts",
    "services/image/album/panel.ts",
  ],
  "services/image/embed.ts": [
    "services/image/embed/deps.ts",
    "services/image/embed/state.ts",
    "services/image/embed/media.ts",
    "services/image/embed/output.ts",
    "services/image/embed/choices.ts",
    "services/image/embed/runs.ts",
    "services/image/embed/forms.ts",
    "services/image/embed/shell.ts",
  ],
  // Agent reach: the six tool bodies with their schemas and descriptions, the three fetch paths and
  // the deadline wrappers. The host keeps the pure parsers and the assembly; the adapter only
  // publishes `AgentReach`. Same product, same IIFE — the export bridge is still exactly
  // `createReach` (test/agent-reach.test.mjs drives the parsers through it).
  "services/agent/reach.ts": [
    "services/agent/reach/deps.ts",
    "services/agent/reach/transport.ts",
    "services/agent/reach/tools.ts",
  ],
  // Skills card: the store host stays DOM-free; the settings card, the delete confirmation and the
  // lazy ZIP-script chain are typed factories one directory down, behind SkillsDeps. Same product,
  // same twelve-member `skillsSvc`, same mounted card.
  "services/agent/skills.ts": [
    "services/agent/skills/deps.ts",
    "services/agent/skills/card.ts",
    "services/agent/skills/product.ts",
  ],
  // Character memory (L3/L4): the engine host keeps the SQL bodies; the one-time IndexedDB move, the
  // deferred DbPort and the v1 import picker are typed factories one directory down, behind
  // CharMemoryDeps. The contract is still the same twelve members plus `_db`.
  "services/memory/char-memory.ts": [
    "services/memory/char-memory/deps.ts",
    "services/memory/char-memory/migrate.ts",
    "services/memory/char-memory/import-ui.ts",
    "services/memory/char-memory/product.ts",
  ],
  // Memory core (L1/L2): the engine host keeps extraction/recall/consolidation; the one-time
  // IndexedDB bank, the deferred DbPort and the transformers loader are typed factories one
  // directory down, behind MemoryDeps. Same `memCore` contract, same plugin lifetime.
  "services/memory/core.ts": [
    "services/memory/core/deps.ts",
    "services/memory/core/migrate.ts",
    "services/memory/core/vector.ts",
    "services/memory/core/product.ts",
  ],
  // Translation engine: the catalog/dictionary rules stay in the host; the DOM walk, the skip
  // lists, the lazy dictionary load, the observer, the dialog patch and the pseudo-element sheet are
  // typed factories one directory down, behind I18nDeps (lib/i18n/ is the slice's own directory).
  "lib/i18n.ts": [
    "lib/i18n/deps.ts",
    "lib/i18n/values.ts",
    "lib/i18n/state.ts",
    "lib/i18n/text.ts",
    "lib/i18n/dict.ts",
    "lib/i18n/observer.ts",
    "lib/i18n/product.ts",
  ],
  // Local speech: the text rules stay in the host; the shell ports, the mutable session state, the
  // synthesis, the playback queue and the per-bubble UI live one directory down. The adapter only
  // publishes `omniTtsSvc` and calls start() — the whole engine used to be the wiring.
  "services/media/tts-text.ts": [
    "services/media/tts/deps.ts",
    "services/media/tts/state.ts",
    "services/media/tts/synth.ts",
    "services/media/tts/play.ts",
    "services/media/tts/ui.ts",
  ],
  // Theme: the host keeps the rule tables; the mixer state, the dual-deck Web Audio mixer, the
  // background field, the style/DOM apply and the settings rows live one directory down. The
  // adapter publishes `themeSvc` and provides `ambient` — the pure export bridge is unchanged.
  "services/ui/theme.ts": [
    "services/ui/theme/effects.ts",
    "services/ui/theme/deps.ts",
    "services/ui/theme/state.ts",
    "services/ui/theme/mixer.ts",
    "services/ui/theme/field.ts",
    "services/ui/theme/style.ts",
    "services/ui/theme/settings-ui.ts",
  ],
  // Deploy executor: the host is assembly only; the declaration surface, the value bridges, the
  // validator, the preview renderer, the journal/port bridges and the three walks (run, rollback,
  // execute) live one directory down. The adapter and the export bridge are unchanged.
  "services/platform/deployer.ts": [
    "services/platform/deployer/types.ts",
    "services/platform/deployer/values.ts",
    "services/platform/deployer/validate.ts",
    "services/platform/deployer/plan.ts",
    "services/platform/deployer/journal.ts",
    "services/platform/deployer/execute.ts",
    "services/platform/deployer/run.ts",
    "services/platform/deployer/rollback.ts",
  ],
  // Session events: the host is assembly only; the declaration surface, the value bridges, the
  // late-bound ports, the projection SQL, the archive lock, the read queries, the append/archive/
  // replay/maintenance phases live one directory down. The export bridge is still exactly
  // `createSessionEvents`.
  "services/session/events.ts": [
    "services/session/events/types.ts",
    "services/session/events/values.ts",
    "services/session/events/ports.ts",
    "services/session/events/projection.ts",
    "services/session/events/lock.ts",
    "services/session/events/queries.ts",
    "services/session/events/append.ts",
    "services/session/events/archive.ts",
    "services/session/events/replay.ts",
    "services/session/events/maintenance.ts",
  ],
  // Deploy card: the host keeps the catalogue and the addressed copy; the state, the executor ports,
  // the card DOM and the first-connect notice live one directory down. The adapter publishes the six
  // `settingsDeploy` members — the copy/catalogue export bridge is unchanged.
  "services/ui/settings-deploy.ts": [
    "services/ui/settings-deploy/deps.ts",
    "services/ui/settings-deploy/state.ts",
    "services/ui/settings-deploy/ports.ts",
    "services/ui/settings-deploy/first-connect.ts",
    "services/ui/settings-deploy/card.ts",
  ],
  // Right-column panel: the host owns the view state machine and the assembly; the DOM half is the
  // typed factory set under services/panel/host/ (bar, canvas, panes, chrome, calls, view, detached
  // window, fixed strip). The adapter keeps `panelSvc`, the kernel registration and the
  // PANEL_VIEWS bridge, so the product's export surface is unchanged.
  "services/panel/panel-host.ts": [
    "services/panel/host/deps.ts",
    "services/panel/host/state.ts",
    "services/panel/host/dom.ts",
    "services/panel/host/chrome.ts",
    "services/panel/host/panes.ts",
    "services/panel/host/call.ts",
    "services/panel/host/view.ts",
    "services/panel/host/detached.ts",
    "services/panel/host/fixed-tabs.ts",
  ],
  // Content canvas: the host keeps the sandbox/envelope rules and the PANEL_BOOTSTRAP IPC text; the
  // iframe element (mount, load/timeout heuristic, bootstrap injection, message relay) and its
  // subscriber list live one directory down behind FrameDeps. The adapter publishes `panelSvcFrame`
  // with the same `v === 1` guard; the export bridge is unchanged.
  "services/panel/panel-frame.ts": [
    "services/panel/frame/deps.ts",
    "services/panel/frame/state.ts",
    "services/panel/frame/frame.ts",
    "services/panel/frame/product.ts",
  ],
  // Character cards: the host keeps the two pure input rules, the migration marker, the frozen
  // export bridge and the assembly; the card layer is split by responsibility one directory down —
  // the port types, the unknown-JSON reads, the SQL `chars` row mapping, the one-time legacy copy,
  // the stateful engine, the browser half (SQL store adapter, IndexedDB copy, panel) and the one
  // dependency resolver. The adapter keeps the frozen `characterSvc` name and the boot trigger, so
  // the export bridge is unchanged.
  "services/data/character.ts": [
    "services/data/character/types.ts",
    "services/data/character/values.ts",
    "services/data/character/affection.ts",
    "services/data/character/store.ts",
    "services/data/character/chars-migrate.ts",
    "core/card-spec.ts",
    "services/data/character/engine.ts",
    "services/data/character/deps.ts",
    "services/data/character/data.ts",
    "services/data/character/panel.ts",
  ],
  // First-run wizard: the host owns the decisions and the assembly; the overlay, its five pages and
  // the stylesheet live one directory down behind OobeDeps. The adapter keeps the `oobeSvc` name,
  // the tray subscription and the first-run timer, so the product surface is unchanged.
  "services/platform/oobe.ts": [
    "services/platform/oobe/deps.ts",
    "services/platform/oobe/state.ts",
    "services/platform/oobe/dialog.ts",
    "services/platform/oobe/styles.ts",
  ],
  // Reply pacing: the host keeps the pure rules (settings parsing, jitter, the group answer plan) and
  // the assembly; the typing row and the two-timer debounce queue live one directory down behind
  // PacingDeps. The adapter only publishes `pacing` — the engine's export bridge is unchanged.
  "services/ui/pacing.ts": [
    "services/ui/pacing/deps.ts",
    "services/ui/pacing/typing.ts",
    "services/ui/pacing/queue.ts",
  ],
  // Character avatars: the host keeps the expression table, the instruction builder and the
  // createAvatar factory; the storage/scene/DOM ports and the settings card live one directory down.
  // The adapter keeps `avatar` and the card mount trigger, so the product surface is unchanged.
  "services/image/avatar.ts": [
    "services/image/avatar/deps.ts",
    "services/image/avatar/card.ts",
  ],
  // Cost log: the host keeps the folding rules and the card fragments; the render pass, the three
  // buttons and every storage/facade read live one directory down behind CostLogDeps. The adapter
  // only registers the load handler — the twelve-name export bridge is unchanged.
  "services/ui/cost-log.ts": [
    "services/ui/cost-log/deps.ts",
    "services/ui/cost-log/card.ts",
    "services/ui/cost-log/actions.ts",
    "services/ui/cost-log/product.ts",
  ],
  // Mobile shell: the host keeps the scroll/menu decisions; the scroll listener with its rAF
  // throttle, the comment anchors and the matchMedia listener live one directory down behind
  // MobileShellDeps. The adapter only provides `mobileShell` and nothing else.
  "services/ui/mobile-shell.ts": [
    "services/ui/mobile-shell/deps.ts",
    "services/ui/mobile-shell/scroll.ts",
    "services/ui/mobile-shell/overflow.ts",
  ],
  // Topbar mode pill: the host keeps every pill/next-mode/follow rule; the providers and guest
  // reads, the storage write, the DOM paint and the two subscriptions live one directory down
  // behind ChannelModeDeps. The adapter only provides `channelMode`.
  "services/ui/channel-mode.ts": [
    "services/ui/channel-mode/deps.ts",
    "services/ui/channel-mode/channel.ts",
    "services/ui/channel-mode/pill.ts",
  ],
  // Topbar billing button: the host keeps the mode gate, both amount spellings, the card markup and
  // the placement arithmetic; the button paint, the popover shell and every host read live one
  // directory down behind TopbarCostDeps. The adapter provides the same `{ __v, refresh }`.
  "services/ui/topbar-cost.ts": [
    "services/ui/topbar-cost/deps.ts",
    "services/ui/topbar-cost/button.ts",
    "services/ui/topbar-cost/popover.ts",
  ],
  // Expression pack: the host keeps the preset table, the instruction builder and the
  // createExpressions factory; the edit route, the thumbnail strip and the settings card live one
  // directory down behind ExpressionsDeps. The adapter only mounts the card.
  "services/image/expressions.ts": [
    "services/image/expressions/deps.ts",
    "services/image/expressions/card.ts",
  ],
  // Think toggle (2026-11-30 mid-a): the policy/level compiler stays in the host (its 14 names are
  // the bridge); the button, the popup menu and every platform read are the typed factory pair one
  // directory down. The adapter only provides `thinkControl`.
  "services/ui/think-control.ts": [
    "services/ui/think-control/deps.ts",
    "services/ui/think-control/toggle.ts",
  ],
  // Private-mode gate (2026-11-30 mid-a): the decisions stay in the host; the passphrase modal and
  // the load-time gate (fetch patch, taps, switch, relock/resume) are the typed factory pair one
  // directory down. The adapter only starts the gate.
  "services/auth/unlock.ts": [
    "services/auth/unlock/deps.ts",
    "services/auth/unlock/modal.ts",
    "services/auth/unlock/gate.ts",
  ],
  // Hot-window KV mount (2026-11-30 mid-a): the queue/mirror engine stays in the host (its two
  // factories are the bridge); the shell probe, adapter choice, namespaces, flush listeners and the
  // published surface are the typed factory pair one directory down.
  "services/platform/storage.ts": [
    "services/platform/storage/deps.ts",
    "services/platform/storage/mount.ts",
  ],
  // Right-sidebar strip (2026-11-30 mid-a): the selection/boot rules stay in the host (their seven
  // names are the bridge); the DOM scan, the delegated click and the three automatic switches are
  // the typed factory pair one directory down. The adapter only mounts it.
  "services/ui/right-sidebar-tabs.ts": [
    "services/ui/right-sidebar-tabs/deps.ts",
    "services/ui/right-sidebar-tabs/strip.ts",
  ],
  // Roleplay checkpoints (2026-11-30 mid-a): the save/restore/list flow stays in the host (its
  // factory is the bridge); the toast, the list dialog, the row decoration and the observers are
  // typed factories one directory down. The adapter only publishes `roleplayCheckpointUi`.
  "services/ui/roleplay-checkpoint-ui.ts": [
    "services/ui/roleplay-checkpoint-ui/deps.ts",
    "services/ui/roleplay-checkpoint-ui/dialog.ts",
    "services/ui/roleplay-checkpoint-ui/rows.ts",
    "services/ui/roleplay-checkpoint-ui/product.ts",
  ],
  // Remote-PC settings card (2026-11-30 mid-a): the placement/status/copy decisions stay in the
  // host (their 13 names are the bridge); the mount, fetch, listeners and shell probe are the typed
  // factory pair one directory down. The adapter keeps the eight storage-key literals.
  "services/local/pc-settings-card.ts": [
    "services/local/pc-settings-card/deps.ts",
    "services/local/pc-settings-card/card.ts",
  ],
  // Left-rail fold groups (2026-11-30 mid-a): the wrap/fold/toggle rules stay in the host (their
  // nine names are the bridge); the nav scan, wrappers, stylesheet, listeners and observer are the
  // typed factories one directory down. The adapter only mounts them.
  "services/ui/sidebar-groups.ts": [
    "services/ui/sidebar-groups/deps.ts",
    "services/ui/sidebar-groups/styles.ts",
    "services/ui/sidebar-groups/groups.ts",
  ],
  // Agent-mode orchestrator (2026-11-30 mid-a): the mode/health/startup rules stay in the host
  // (their ten names are the bridge); the panel DOM and the boot wiring are the typed factories one
  // directory down. The adapter only starts the orchestrator.
  "services/ui/agent-mode-orchestrator.ts": [
    "services/ui/agent-mode-orchestrator/deps.ts",
    "services/ui/agent-mode-orchestrator/panel.ts",
    "services/ui/agent-mode-orchestrator/orchestrator.ts",
  ],
  // Fishbowl run loop: the host keeps the selection/limit rules; the loop, the storage accessors,
  // the tick event and the four facade calls live one directory down behind FishbowlDeps. The
  // adapter publishes the same eighteen-member `fishbowlSvc`; the export bridge is unchanged.
  "services/agent/fishbowl.ts": [
    "services/agent/fishbowl/deps.ts",
    "services/agent/fishbowl/state.ts",
    "services/agent/fishbowl/settings.ts",
    "services/agent/fishbowl/loop.ts",
    "services/agent/fishbowl/product.ts",
  ],
  // Autopilot run loop: the host keeps the decision rules; the storage policy, the loop, the TTS
  // gate, the pause chips and the two page globals live one directory down behind AutopilotDeps.
  // The adapter publishes `autopilotCfg` / `autopilotSvc` unchanged.
  "services/agent/autopilot.ts": [
    "services/agent/autopilot/deps.ts",
    "services/agent/autopilot/state.ts",
    "services/agent/autopilot/settings.ts",
    "services/agent/autopilot/loop.ts",
    "services/agent/autopilot/product.ts",
  ],
  // Checkpoint storage: the host keeps the envelope/prune/restore rules; the IndexedDB adapter, the
  // SHA-256 digest and the roleplay host live one directory down behind CheckpointDeps. The adapter
  // provides the same `checkpoints` contract through hostApi; the export bridge is unchanged.
  "services/data/checkpoints.ts": [
    "services/data/checkpoints/deps.ts",
    "services/data/checkpoints/idb.ts",
    "services/data/checkpoints/host.ts",
    "services/data/checkpoints/product.ts",
  ],
  // Remote desk: the host keeps the sixteen tool definitions; the gate, both transports with their
  // deadlines and the image exits live one directory down behind PcToolsDeps. The adapter provides
  // the same ten-member `pcTools` contract (`__v` still 2); the export bridge is unchanged.
  "services/local/pc-tools.ts": [
    "services/local/pc-tools/deps.ts",
    "services/local/pc-tools/gate.ts",
    "services/local/pc-tools/transport.ts",
    "services/local/pc-tools/image.ts",
    "services/local/pc-tools/product.ts",
  ],
  // Host provider: the host keeps the pure routing/decision rules and the registry; the shell probe,
  // the pre-router fetch capture, the boot gate, the URL router and the saved-base handshake live one
  // directory down behind HostDeps. The adapter publishes the same `hostSvc`; the bridge is unchanged.
  "services/platform/host.ts": [
    "services/platform/host/deps.ts",
    "services/platform/host/gate.ts",
    "services/platform/host/router.ts",
    "services/platform/host/base.ts",
    "services/platform/host/product.ts",
  ],
  // Runtime kernel host: the kernel class stays; the plugin registry, the private root with the loud
  // `db` stub, the two default ports and the `runtimeCore` object live one directory down behind
  // RuntimeHostDeps. The export bridge is still `createContext` + `RuntimeContext`.
  "core/runtime.ts": [
    "core/runtime/deps.ts",
    "core/runtime/defaults.ts",
    "core/runtime/host.ts",
    "core/runtime/product.ts",
  ],
  // Runtime manifest host: the parser/kernel/first-connect rules stay; the web provider set, the
  // /api/runtime fetch, the DOMContentLoaded boot and the `runtimeManifest` facade live one directory
  // down behind ManifestDeps. The 13-name export bridge is unchanged.
  "core/runtime-manifest.ts": [
    "core/runtime-manifest/deps.ts",
    "core/runtime-manifest/state.ts",
    "core/runtime-manifest/providers.ts",
    "core/runtime-manifest/net.ts",
    "core/runtime-manifest/apply.ts",
    "core/runtime-manifest/product.ts",
  ],
};

/** Services + core + lib: one emit loop, three output roots. */
const SERVICES = Object.keys(WIRINGS).concat(Object.keys(CORE_WIRINGS), Object.keys(LIB_WIRINGS));

/** Per-layer artifact root; anything else keeps the flat `public/<ts path>.js` shape. */
const SHARED_ROOTS = { core: "core", lib: "lib" };

/** `core/x.ts` → public/shared/core/x.js; `lib/x.ts` → public/shared/lib/x.js; else public/x.js.
 * 导出给 codemap：宿主 → 产物的映射只在这里推导，查询入口不复制这条规则。 */
export function artifactPathOf(tsPath) {
  const slash = tsPath.indexOf("/");
  const layer = slash < 0 ? "" : tsPath.slice(0, slash);
  const shared = SHARED_ROOTS[layer];
  if (!shared) return path.join(ROOT, "public", tsPath.replace(/\.ts$/, ".js"));
  const rel = tsPath.slice(slash + 1).replace(/\.ts$/, ".js");
  return path.join(ROOT, "public", "shared", shared, rel);
}

/**
 * 以 ESM（`type="module"`）形态发射的产物登记 —— **单一真源**。
 *
 * 为什么需要它（2026-12-07）：`services/**` 的产物默认是 IIFE 经典脚本，因此**不能写值 import**
 * （`import { x } from "./y"`）：剥不掉、带进产物、装载即 SyntaxError。这条约束把每个模块的
 * 依赖都逼进 `window.hostApi` 注册表，于是「一个 deps.ts 背 54 个隐性依赖」。改成 module 后
 * 值 import 合法、依赖回到静态图，且浏览器的模块缓存天然保证单例（不会像 esbuild bundle 那样
 * 重复实例化有状态服务）。
 *
 * 已实测的两条前提（2026-12-07，真机 IAB）：
 *   1. `type="module"` 与 `defer` 经典脚本**同队列、按文档顺序执行**（A-classic → B-module →
 *      C-classic），所以单个产物改 module 不会打乱 boot 顺序，可以渐进迁移；
 *   2. ESM 产物同时写全局（双轨）时，经典消费者照旧能读 `window.<name>`。
 *
 * 迁移姿势：把源路径加进这个集合 → emit 产出「保留 export + 重写 import 路径 + 不包 IIFE +
 * 末尾 bridge 全局」的产物 → build.mjs 读同一集合输出 `t: "module"`。
 */
export const MODULE_ARTIFACTS = new Set([
  // 第一批：全部「无 SOURCE_PARTS」的产物（142 个）。有片段的 66 个暂留 classic ——
  // 片段依赖「同一 IIFE 作用域按名字互引」，改成 module 要换真 import，属下一阶段。
  "core/capability.ts",
  "core/db.ts",
  "core/host-api.compat.ts",
  "core/slot-registry.ts",
  "core/trust-gate.ts",
  "lib/db-search.ts",
  "lib/dom.ts",
  "lib/escape.ts",
  "lib/zip-read.ts",
  "lib/zip-write.ts",
  "services/agent/agent-kernel.ts",
  "services/agent/agent-local-tools.ts",
  "services/agent/ambient-tools.ts",
  "services/agent/call-loop.ts",
  "services/agent/council-tools.ts",
  "services/agent/env-context.ts",
  "services/agent/events.ts",
  "services/agent/job-tools.ts",
  "services/agent/peer-actions.ts",
  "services/agent/peer-calls.ts",
  "services/agent/playback.ts",
  "services/agent/registry.ts",
  "services/agent/skills-import.ts",
  "services/agent/source-tools.ts",
  "services/agent/story.ts",
  "services/agent/text-search.ts",
  "services/agent/tool-runtime.ts",
  "services/agent/trace-boot.ts",
  "services/agent/trace.ts",
  "services/agent/turn-runtime.ts",
  "services/agent/turn.ts",
  "services/agent/workflow-runner.ts",
  "services/agent/workflow-schema.ts",
  "services/auth/token.ts",
  "services/chat/compact.ts",
  "services/chat/context.ts",
  "services/chat/doc-extract.ts",
  "services/chat/markdown.ts",
  "services/chat/model-caps.ts",
  "services/chat/pipeline.ts",
  "services/chat/reasoning.ts",
  "services/chat/request.ts",
  "services/chat/retry.ts",
  "services/chat/system-prompts.ts",
  "services/chat/text-format.ts",
  "services/chat/turn-events.ts",
  "services/chat/turn-plan.ts",
  "services/conv/app-mode.ts",
  "services/conv/auto-relay.ts",
  "services/conv/autoname.ts",
  "services/conv/group-chat.ts",
  "services/conv/lifecycle.ts",
  "services/conv/store.ts",
  "services/conv/summary.ts",
  "services/cost/ledger.ts",
  "services/data/chat-realtime.ts",
  "services/data/chat-stream.ts",
  "services/data/lorebook.ts",
  "services/data/presets.ts",
  "services/data/prompt-profile.ts",
  "services/image/cache.ts",
  "services/image/channels.ts",
  "services/image/chat.ts",
  "services/image/portrait.ts",
  "services/image/quota.ts",
  "services/local/local-exec-tools.ts",
  "services/local/service-manager.ts",
  "services/media/cloud-tts.ts",
  "services/memory/auto-write.ts",
  "services/memory/config.ts",
  "services/model-router/model-catalog.ts",
  "services/model-router/model-think.ts",
  "services/model-router/provider-merge.ts",
  "services/model-router/providers.ts",
  "services/panel/tab-state.ts",
  "services/platform/db-d1.ts",
  "services/platform/db-http.ts",
  "services/platform/db-node.ts",
  "services/platform/db-tauri.ts",
  "services/platform/db.ts",
  "services/platform/endpoints.ts",
  "services/platform/tauri.ts",
  "services/plugin/channels.ts",
  "services/plugin/loader.ts",
  "services/plugin/plugin-tools.ts",
  "services/policy/registry-adapter.ts",
  "services/policy/tool-mode.ts",
  "services/policy/tool-policy.ts",
  "services/policy/tool-search.ts",
  "services/sandbox/views.ts",
  "services/save-file.ts",
  "services/session/store.ts",
  "services/sync/char-sync-merge.ts",
  "services/sync/chat-events.ts",
  "services/tools/agent/cards/index.ts",
  "services/tools/agent/character/index.ts",
  "services/tools/agent/choices/index.ts",
  "services/tools/agent/cost/index.ts",
  "services/tools/agent/history/index.ts",
  "services/tools/agent/image/index.ts",
  "services/tools/agent/skill/index.ts",
  "services/tools/agent/speak/index.ts",
  "services/tools/agent/subagent/index.ts",
  "services/tools/agent/theme/index.ts",
  "services/tools/agent/video/index.ts",
  "services/ui/android-mark.ts",
  "services/ui/bind.ts",
  "services/ui/feedback.ts",
  "services/ui/fishbowl-cta.ts",
  "services/ui/history-tree.ts",
  "services/ui/left-sidebar-toggle.ts",
  "services/ui/roleplay-checkpoint-plan.ts",
  "services/ui/settings-agent-tools.ts",
  "services/ui/settings-appearance.ts",
  "services/ui/settings-autoname.ts",
  "services/ui/settings-background.ts",
  "services/ui/settings-base-id.ts",
  "services/ui/settings-card-order.ts",
  "services/ui/settings-card.ts",
  "services/ui/settings-cat-nav.ts",
  "services/ui/settings-custom-pricing.ts",
  "services/ui/settings-deepseek-kit.ts",
  "services/ui/settings-dev-tools.ts",
  "services/ui/settings-footer-keeper.ts",
  "services/ui/settings-gen-params.ts",
  "services/ui/settings-multi-agent.ts",
  "services/ui/settings-orphan-observer.ts",
  "services/ui/settings-persona.ts",
  "services/ui/settings-personalize.ts",
  "services/ui/settings-reply-style.ts",
  "services/ui/settings-toggles.ts",
  "services/ui/settings-voice-input.ts",
  "services/ui/settings-web-search.ts",
  "services/ui/sidebar-collapse.ts",
  "services/ui/stage-tools.ts",
  "services/ui/swallow.ts",
  "services/ui/sync-indicator.ts",
  "services/ui/think-level-map.ts",
  "services/ui/tool-mode-card.ts",
  "services/ui/tools-pages.ts",
  "services/ui/version-painter.ts",
  "services/ui/welcome-greeting.ts",
  "services/usage/stats.ts",
]);

/**
 * 源里的 import 说明符 → 产物里可解析的 URL。
 *
 * 源与产物不在同一目录层级（`lib/x.ts` 的产物在 `public/shared/lib/x.js`），所以源的相对
 * 路径在产物里会解析到错的文件。这里解析成源绝对路径，再用 {@link artifactPathOf} 求产物路径，
 * 最后转成站点绝对 URL —— 绝对 URL 不依赖产物自身位置，永远不会错。
 *
 * @param sourceRel - 发起 import 的源文件（仓根相对，正斜杠）。
 * @param specifier - 形如 `./a`、`../b/c`、`../../../lib/escape` 的相对说明符。
 * @returns 站点绝对 URL（如 `/shared/lib/escape.js`）；解析不了的返回 undefined，由调用方保留原样。
 */
export function artifactSpecifierOf(sourceRel, specifier) {
  if (!specifier.startsWith(".")) return undefined;
  const resolved = path.posix.normalize(
    path.posix.join(path.posix.dirname(sourceRel), specifier),
  );
  const withExt = /\.ts$/.test(resolved) ? resolved : resolved + ".ts";
  const candidates = [withExt, resolved + "/index.ts"];
  for (const cand of candidates) {
    if (!fs.existsSync(path.join(ROOT, cand))) continue;
    const artifactAbs = artifactPathOf(cand);
    const rel = path.relative(path.join(ROOT, "public"), artifactAbs).split(path.sep).join("/");
    return "/" + rel;
  }
  return undefined;
}

/**
 * 本发射器「拥有」的全部 public/ 产物（仓根相对路径，正斜杠）。
 *
 * 存在的理由：门禁要回答「public/ 下这份 .js 是谁生产的」。让门禁自己再写一份 TS→产物映射，
 * 就是同一事实的第二份副本——改了登记表而副本没改，门禁会对着旧世界判红或假绿。
 * tooling/scripts/check-public-artifacts.mjs 直接 import 这里，唯一真源留在 WIRINGS/CORE_WIRINGS/
 * LIB_WIRINGS/PLAIN_SOURCES 四张表里。
 */
export function listEmittedArtifacts() {
  const services = SERVICES.map((tsPath) => path.relative(ROOT, artifactPathOf(tsPath)).split(path.sep).join("/"));
  const plain = Object.keys(PLAIN_SOURCES).map((tsPath) => PLAIN_SOURCES[tsPath]);
  return services.concat(plain).sort();
}

/**
 * 一条循环、两种形状：开发产物（prepare 物化、不入库）与生产压缩（tooling/l0/prod.mjs 的输入）必须点名同一批
 * 目标。这张表由登记表算出来，压缩通道直接复用 —— 多写一份「哪些文件要压」的副本，就等着它和
 * WIRINGS 漂移（压漏一个产物，页面上就是一份旧的开发脚本照常跑）。
 * 默认开发通道的 --check/--write 与生产通道的 --write/--check 都从这里取目标。
 */
export function buildTargets() {
  return SERVICES.map((tsPath) => ({ tsPath, artifactPath: artifactPathOf(tsPath), plain: false })).concat(
    Object.keys(PLAIN_SOURCES).map((tsPath) => ({ tsPath, artifactPath: path.join(ROOT, PLAIN_SOURCES[tsPath]), plain: true })),
  );
}

/** 一个目标 → 开发形态文本（生产通道先拿到它，再交给 esbuild 压缩；两边内容同源）。 */
export function emitTarget(target) {
  return target.plain ? emitPlainOne(target.tsPath) : emitOne(target.tsPath);
}

/** 生产通道共用：本运行时能否从 TS 源重发射（决定 prod --check 是「重算比对」还是「清单自洽」）。 */
export function canEmit() {
  return stripTypeScriptTypes !== null;
}

/** 固定 URL 形状：只剥类型，不加接线、不包 IIFE —— classic 全局作用域就是契约的一部分。 */
function emitPlainOne(tsPath) {
  if (!stripTypeScriptTypes) throw new Error("本 Node 没有 stripTypeScriptTypes（需 22.13+）");
  const src = fs.readFileSync(path.join(ROOT, tsPath), "utf8");
  let stripped = stripTypeScriptTypes(src, { sourceMap: false });
  // 剥离器按列留空格（类型声明整行变空白）。这些产物会被 devtools / 第三方页直接阅读，
  // 行尾与开头空行一并清掉；内容行保持源文件顺序。
  stripped = stripped.replace(/[^\S\r\n]+$/gm, "").replace(/^(?:[^\S\r\n]*\r?\n)+/, "").replace(/\s*$/, "\n");
  // 这条链没有 esbuild 兜底：classic 产物残留 import/export 会装载即 SyntaxError。
  if (/^[ \t]*(?:import|export)\b/m.test(stripped)) {
    throw new Error(`${tsPath} 剥离后仍含 top-level import/export：plain 源只能用可擦除的类型导出`);
  }
  return stripped;
}

/**
 * 读一个接线文件，按 emit 的装配规则返回可拼进产物的文本。
 *
 * 接线自 2026-11-30 起是 TS（tooling/l0/wiring/**\/*.ts，classic 脚本语义不变）：类型注解与
 * `declare` 块同样走 stripTypeScriptTypes —— 与 TS 源同一个 API、同一份擦除语义。剥离后清行尾
 * 空白（类型位置被擦成空格，行尾空格在产物里没有意义，还会让 git diff --check 报
 * blank-at-eol）；没有类型时剥离是恒等变换，产物字节与迁移前逐字节一致。
 *
 * 守卫：接线是 classic 脚本，剥离后残留顶层 import/export 就是装载即 SyntaxError。这里 fail-closed
 * 点名文件，而不是等语法门去猜产物里的哪一段坏了。
 */
function readWiringRaw(rel) {
  return fs.readFileSync(path.join(ROOT, rel), "utf8");
}

/** 剥离一段接线文本的类型面并执行 classic 守卫。WIRING_PARTS 必须在**拼接后**调用一次：
 * 片段各自是半个 IIFE（00-core 只开、宿主只关），单独喂给剥离器是语法错误。 */
function stripWiringText(raw, rel) {
  const stripped = stripTypeScriptTypes(raw, { sourceMap: false });
  if (/^[ \t]*(?:import|export)\b/m.test(stripped)) {
    throw new Error(`接线 ${rel} 剥离后仍含顶层 import/export：接线只能用可擦除的类型语法`);
  }
  return stripped.replace(/[^\S\r\n]+$/gm, "").replace(/\s*$/, "\n");
}

function readWiringSource(rel) {
  const raw = readWiringRaw(rel);
  // .js 保留原样读取：迁移完成前旧登记项仍能发射（这条分支不剥类型，避免改变历史产物字节）。
  if (!rel.endsWith(".ts")) return raw.replace(/\s*$/, "\n");
  return stripWiringText(raw, rel);
}

/** TS → classic：剥类型 → 去顶层 export 前缀 → 接线文件，整体包进一个 IIFE。
 * SOURCE_PARTS 命中的宿主先拼源片段（见登记表处的拼接语义），装配面与出域名单不变。 */
function emitOne(tsPath) {
  if (!stripTypeScriptTypes) throw new Error("本 Node 没有 stripTypeScriptTypes（需 22.13+）");
  // 2026-12-07：ESM 形态。第一批只支持「无 SOURCE_PARTS」的单文件产物——片段拼接依赖
  // 「同一 IIFE 作用域按名字互引」，改成 module 后必须换成真 import，那是另一套改写规则。
  // 有片段却登记为 module 视为配置错误，fail-closed。
  const isModule = MODULE_ARTIFACTS.has(tsPath);
  const sourceParts = SOURCE_PARTS[tsPath];
  if (isModule && sourceParts !== undefined) {
    throw new Error(`MODULE_ARTIFACTS 暂不支持带 SOURCE_PARTS 的产物：${tsPath}`);
  }
  const chunksOf = sourceParts !== undefined ? [tsPath].concat(sourceParts) : [tsPath];
  // 拼接集内模块的基名集合：值 import 只剥指向这些模块的行，剥不动的不碰（留给语法门报错）。
  // 基名比较而不是整段说明符：片段可以住在子目录里，`./settings/agent` 与同目录的
  // `./sync-context`、以及子目录片段对宿主的 `../settings` 都指向拼接集内模块，相对前缀与
  // 子路径都要能剥；后缀 `.ts` 在拼接集的说明符里不出现，这里一并容忍。
  const localBasenames = new Set(chunksOf.map((rel) => path.basename(rel).replace(/\.ts$/, "")));
  // 类型剥离会把被擦掉的声明与注解留成空格（Node 保留列宽），其中还夹着它替换非 ASCII 字符时
  // 留下的 Unicode 空格（U+2002 等）。这些行尾空白会让每条新增行在 `git diff --check` 里报
  // blank-at-eol，而产物里没有任何一行的行尾空白是有意义的：TS 源与接线文件本身都不带行尾
  // 空白，剥离器只在类型位置补空格，从不往字符串字面量里放空格。因此对全部产物统一清行尾
  // （除换行符外的所有空白），不再维护一张「哪些宿主需要清」的登记表（登记表只会漏）。
  const exportedNames = [];
  const bodies = [];
  for (const rel of chunksOf) {
    if (!fs.existsSync(path.join(ROOT, rel))) throw new Error(`服务 ${tsPath} 的源片段缺失：${rel}`);
    const src = fs.readFileSync(path.join(ROOT, rel), "utf8");
    let stripped = stripTypeScriptTypes(src, { sourceMap: false });
    // 顶层导出的名字先记下来：它们是模块的公开面，产物末尾要桥接回全局（测试与既有调用方按名字
    // 取）；没导出的私有辅助不进全局，见下面的 IIFE 包裹。SOURCE_PARTS 下只桥宿主的名字——
    // 片段即使有值 export 也只是 IIFE 内的装配件，出域名单必须零变化。
    if (rel === tsPath) {
      for (const m of stripped.matchAll(
        /^export (?=(?:async\s+)?(?:const|let|var|function|class)\b)(?:async\s+)?(?:const|let|var|function|class) ([A-Za-z_$][\w$]*)/gm,
      )) {
        exportedNames.push(m[1]);
      }
    }
    // 只去「顶层值导出」前缀（interface/type 已被剥离器擦掉）；
    // 作者风格约定：字符串/注释里不得出现行首的 "export const|let|var|function|class"。
    // `async function` 也是值导出：此前漏剥会在 classic 产物里留下 export 关键字
    // （装载即 SyntaxError——语法门抓得住，但先坏在测试装载）。
    // ESM 产物例外：export 必须保留，那正是它的公开面。
    if (!isModule) stripped = stripped.replace(/^export (?=(?:async\s+)?(?:const|let|var|function|class)\b)/gm, "");
    // ESM 产物：把值 import 的说明符改写成站点绝对 URL。源与产物层级不同（lib/x.ts 的产物在
    // public/shared/lib/x.js），照抄源的相对路径会解析到错的文件。改写不了的原样保留，语法门会报。
    if (isModule) {
      stripped = stripped.replace(
        /^([ \t]*import\s[^;]*?\bfrom\s*)(['"])((?:\.{1,2}\/)[\w.$/-]+)\2([ \t]*;?[ \t]*)$/gm,
        (line, head, quote, spec, tail) => {
          const url = artifactSpecifierOf(rel, spec);
          return url === undefined ? line : head + quote + url + quote + tail;
        },
      );
    }
    // SOURCE_PARTS：剥掉指向拼接集内模块的**单行值 import**（import type 已被剥离器整行擦掉）。
    // 剥成空行而不是删行：保持各片段行号与源文件对齐，报错栈可追。
    if (sourceParts !== undefined) {
      stripped = stripped.replace(
        /^[ \t]*import\s[^;]*?\bfrom\s*(['"])((?:\.{1,2}\/)[\w.$/-]+)\1[ \t]*;?[ \t]*$/gm,
        (line, quote, spec) => (localBasenames.has(path.posix.basename(spec).replace(/\.ts$/, "")) ? "" : line),
      );
    }
    stripped = stripped.replace(/[^\S\r\n]+$/gm, "");
    bodies.push(stripped.replace(/\s*$/, "\n"));
  }
  const body = bodies.join("\n");
  // services / core / lib 共用一条发射路径，接线表也合看（每层都有唯一登记，互不覆盖）。
  const wiringRel = Object.prototype.hasOwnProperty.call(WIRINGS, tsPath)
    ? WIRINGS[tsPath]
    : Object.prototype.hasOwnProperty.call(CORE_WIRINGS, tsPath)
      ? CORE_WIRINGS[tsPath]
      : LIB_WIRINGS[tsPath];
  if (wiringRel === undefined) throw new Error(`服务 ${tsPath} 没有登记接线文件`);
  const wiringPath = path.join(ROOT, wiringRel);
  if (!fs.existsSync(wiringPath)) throw new Error(`服务 ${tsPath} 的接线文件缺失：${wiringRel}`);
  const parts = WIRING_PARTS[tsPath];
  let wiring;
  if (parts !== undefined) {
    for (const rel of parts) {
      if (!fs.existsSync(path.join(ROOT, rel))) throw new Error(`服务 ${tsPath} 的接线片段缺失：${rel}`);
    }
    // 先拼后剥：片段是半个 IIFE / 半个函数体，单独剥离会报语法错（2026-12-08 起片段也是 .ts）。
    wiring = stripWiringText(parts.map(readWiringRaw).join("\n"), wiringRel);
  } else {
    wiring = readWiringSource(wiringRel);
  }
  // 整个产物包进 IIFE：工厂函数与私有辅助（recOf / strOf / normalize …）留在函数作用域，
  // 只有「原本 export 过的名字」和 window.__x 赋值出域。裸顶层声明在 classic 脚本里共享全局，
  // 后加载者会覆盖先加载者——2026-11-15 真窗事故：26 个产物都声明顶层 recOf，其中两处靠它
  // 返回 null 判「不是对象」，被返回 {} 的版本盖掉后世界书导入静默返回 0 条。
  // 接线文件与工厂同处一个作用域，所以闭包取工厂不受影响；接线自带的 IIFE 保留（幂等）。
  const bridge = exportedNames.map((n) => "globalThis." + n + " = " + n + ";").join("\n");
  if (isModule) {
    // ESM 形态（2026-12-07）：不包 IIFE —— `export` 必须留在顶层才是模块的公开面。
    // 接线文件与 bridge 都保留，构成「双轨」：ESM 消费者 import，经典消费者读全局。
    // 这也是渐进迁移的前提——先让一个产物变成 module，其他 classic 产物照旧通过 window 访问它。
    // 实测（真机 IAB）：type="module" 与 defer 经典脚本同队列、按文档顺序执行，顺序不变。
    return (
      body.replace(/\s*$/, "\n") +
      "\n" +
      wiring +
      (bridge === "" ? "" : "\n" + bridge) +
      "\n"
    );
  }
  return (
    "(function () {\n" +
    body.replace(/\s*$/, "\n") +
    "\n" +
    wiring +
    (bridge === "" ? "" : "\n" + bridge + "\n") +
    "})();\n"
  );
}

async function main() {
  const argv = process.argv.slice(2);
  const has = (name) => argv.includes(name);
  // 生产压缩不是本文件的第二套实现：命令形状留在这里（`emit --minify` 是最容易记住的入口），
  // 真身是 tooling/l0/prod.mjs —— 它复用上面导出的 buildTargets/emitTarget，产物写进
  // build/prod/public 覆盖层。动态 import 是刻意的：prod.mjs 静态 import 本文件，静态反向
  // import 会成环；走到这里时本模块已初始化完毕，环不会发生。
  if (has("--minify")) {
    const { run } = await import("./prod.mjs");
    return run(argv.filter((a) => a !== "--minify"));
  }
  const results = [];
  let drift = 0;
  // 一条循环、两种形状：服务形状走 emitOne（剥离 + 接线 + IIFE），固定 URL 形状走 emitPlainOne。
  const targets = buildTargets();

  for (const target of targets) {
    const artifactPath = target.artifactPath;
    if (!stripTypeScriptTypes) {
      results.push({ tsPath: target.tsPath, artifactPath, skipped: true });
      continue;
    }
    const fresh = emitTarget(target);
    const current = fs.existsSync(artifactPath) ? fs.readFileSync(artifactPath, "utf8") : null;
    const dirty = current !== fresh;
    if (dirty) drift++;
    results.push({ tsPath: target.tsPath, artifactPath, dirty, fresh });
  }

  if (has("--write")) {
    if (!stripTypeScriptTypes) {
      console.log("[tooling/l0/emit] ✗ 本 Node 没有 stripTypeScriptTypes（需 22.13+），拒绝静默跳过 --write");
      process.exit(1);
    }
    for (const r of results) {
      if (!r.skipped && r.dirty) {
        fs.mkdirSync(path.dirname(r.artifactPath), { recursive: true });
        fs.writeFileSync(r.artifactPath, r.fresh, "utf8");
        console.log(`  ~ ${path.relative(ROOT, r.artifactPath)} 已重发射`);
      }
    }
    console.log(`[tooling/l0/emit] --write 完成（${SERVICES.length} 个服务 + ${Object.keys(PLAIN_SOURCES).length} 个固定 URL 脚本，重发射 ${results.filter((r) => !r.skipped && r.dirty).length} 个）`);
    return;
  }

  for (const r of results) {
    if (r.skipped) {
      console.log(`  - ${r.tsPath}：本 Node 无类型剥离 API，跳过核对（产物以磁盘现状为准，需 Node 24 重发射）`);
      continue;
    }
    console.log(`  ${r.dirty ? "✗ 漂移" : "✓ 同步"}  ${r.tsPath} → ${path.relative(ROOT, r.artifactPath)}`);
  }
  if (has("--check")) {
    if (drift) {
      console.log(`[tooling/l0/emit] ✗ ${drift} 个产物与 TS 源脱钩：本地跑 node tooling/l0/emit.mjs --write`);
      process.exit(1);
    }
    console.log("[tooling/l0/emit] --check 通过：全部产物与 TS 源一致");
    return;
  }
  console.log("[tooling/l0/emit] 只读完成（--check 报漂移 / --write 重发射）");
}

// CLI 守卫（与 tooling/l0/bundle.mjs 同款）：登记表要能被门禁 import 而不触发一次 CLI 报告——
// 无条件的 main() 会打印整张表，--check 模式下还会因漂移直接 process.exit(1)，把 import 变成地雷。
const isCli = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isCli) {
  main().catch((e) => {
    console.log("[tooling/l0/emit] ✗ " + (e && e.message ? e.message : e));
    process.exit(1);
  });
}
