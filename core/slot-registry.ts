// core/slot-registry.ts — the L1b slot registry: types, the frozen data table and the runtime.
//
// Why it exists: settings/sidebar cards used to be mounted by whoever loaded first, each doing its
// own getElementById('xxxSlot') with one of three lookup styles and a hand-strung `||` fallback
// chain. A wrong chain made a card vanish on some devices — no error, no log. This file collapses
// "which slots exist, who mounts into them, where they fall back" from the call sites into one
// table.
//
// Slotless wave (2026-11-30): index.html no longer ships the 15 `<div id="...Slot">` hosts. Each
// spec names its host container in `parent` (plus an optional `before` anchor and `className`), and
// the runtime creates the div on init in table order. A card that needs a new section can declare
// its own slot through declareCard(parent: ...), so adding a card stays a one-file change.
//
// Contract layer only: no imports, nothing written to window (the L1a frozen list forbids new
// globals). The runtime twin is public/shared/core/slot-registry.js; the app side consumes only the
// interfaces below. Zero type escapes — the check-types escape ratchet only goes down, so a new
// file must start at 0.
//
// Three semantics read out of the implementations that callers MUST keep:
//  1. Occupancy is keyed by card id, not slot: `if (!slot || document.getElementById(cardId))
//     return;` everywhere — a slot may hold several cards, a cardId mounts exactly once.
//  2. Order is card-level, not slot-level: some cards prepend, some append. A `mount` field on
//     SlotSpec would therefore be a fake contract; order travels with the claim instead.
//  3. Two fallback kinds must stay separate: falling back to another slot keeps the card styling,
//     falling back to the #settings root changes the style context entirely. Hence `fallbacks` and
//     `rootFallback` are two fields, never one.
//
// The mount API (declareCard) absorbs the old three-line boilerplate — `pick` → `claim` →
// `getElementById(cardId)` guard — one card at a time. It re-uses pick/claim unchanged (no
// re-resolution logic of its own), stamps `data-card="<id>"` on the mounted element so card CSS
// can move under a per-card scope, and fences build() failures into a visible placeholder card:
// the original wrong-chain bug was "a card vanish on some devices — no error, no log", so a mount
// failure here must never be silent — fence + console.error. A build() that returns without
// leaving `getElementById(id)` resolvable is reported as "no-card" (the same vanish, now logged).
// Existing pick/claim call sites stay valid; migration is per-card, and a card whose guard id
// sits on an inner control must move that id onto the card element before converting.
// There is no dev HUD error channel today (the dev console service captures chat traffic only),
// so the fence reports through console.error only; hook a HUD here if one ever appears.
//
// Every `evidence` entry below is re-read by the test against the named file and line; evidence
// that does not actually contain the slot id fails the build.
// @module core/slot-registry

// Slot ids (15; the table is the only copy — index.html ships no slot hosts since the slotless wave).

/**
 * Slot ids. **The order is the former document order of index.html**, not alphabetical — the
 * settings page's section order lives in the host categories, and a reordered table would drop
 * cards into the wrong section (registry init creates known slots in this order).
 */
export type SlotId =
  | "setAccountSlot"
  | "setAppearanceTopSlot"
  | "setAppearanceThemeSlot"
  | "setChatSlot"
  | "setAgentSlot"
  | "setPersonalizeSlot"
  | "setSkillSlot"
  | "setImageChatSlot"
  | "settingsImageSlot"
  | "setModelApiSlot"
  | "settingsVoiceSlot"
  | "setDevSlot"
  | "setCostSlot"
  | "agentConsoleSlot"
  | "fishbowlSlot";

/**
 * Which area a slot belongs to. Only two values, because the **mount timing differs**: settings-area
 * slots render when the settings drawer opens (modules skip silently with `if (!slot) return`),
 * while shell-area slots mount at startup (sidebar is always present). Merging them into one area
 * makes "should the card exist while the drawer is closed" unanswerable.
 */
export type SlotArea = "settings" | "shell";

/**
 * Who mounts into the slot.
 * `index-inline` is kept only as the legacy vocabulary for externally authored manifests: since the
 * slotless wave no frozen slot is mounted from index.html — the registry creates every host by
 * `parent`, and the cards arrive from typed modules. A spec declaring `index-inline` today would be
 * a regression, and the test rejects it.
 */
export type SlotOwner = "module" | "index-inline";

/** Contract for a single slot. */
export interface SlotSpec {
  readonly id: SlotId;
  /** Document order, starting at 1. Registry init creates known slots in this order. */
  readonly order: number;
  readonly area: SlotArea;
  /**
   * CSS selector of the host container the registry creates the slot into. A missing parent means
   * "this page has no such section" — the slot is not created and resolution walks `fallbacks` /
   * `rootFallback` exactly as it did when index.html still shipped the div.
   */
  readonly parent: string;
  /** Optional insertion anchor inside `parent`: the created slot goes before this selector. */
  readonly before?: string;
  /** Optional class stamped on the created slot (`.sidebar-slot` for the two shell slots). */
  readonly className?: string;
  /** Slots to try, in order, when this one is missing (longest observed chain: 2 hops). */
  readonly fallbacks: readonly SlotId[];
  /**
   * Whether falling through to the `#settings` root container is allowed. true means "render at
   * the page root rather than drop the card silently", at the cost of a changed style context
   * (see the fallback note in the table below).
   */
  readonly rootFallback: boolean;
  readonly owner: SlotOwner;
  /** Mobile host container id: used when the slot itself is invisible or absent. */
  readonly mobileHost?: string;
  /** Proof as `<path relative to public/>:<line>`; dynamic specs carry `runtime:declareCard`. */
  readonly evidence: string;
}

// Resolution and claim shapes (signatures only).

/** Slot presence probe. A function on purpose, so resolution is testable without a DOM. */
export type SlotPresence = (id: SlotId) => boolean;

/** The result of one resolution. */
export interface SlotResolution {
  readonly requested: SlotId;
  /** Final host; `root` is true when the host is the requested slot's #settings root instead. */
  readonly host: SlotId;
  /** The chain actually walked (including `requested`). Longer than 1 means a fallback fired — warn once. */
  readonly via: readonly SlotId[];
  readonly root: boolean;
}

/** Resolver: given a request and a presence probe, returns the landing spot; null when the whole chain is gone and root fallback is not allowed. */
export type SlotResolver = (requested: SlotId, present: SlotPresence) => SlotResolution | null;

/** A claim. Keyed by cardId — one card mounts once; the slot is only where it lands (header note 1). */
export interface SlotClaim {
  readonly cardId: string;
  readonly slotId: SlotId;
}

/** Claim verdict: `occupied` is the normal idempotent path (a re-mount is blocked), not an error. */
export type SlotClaimResult =
  | { readonly ok: true }
  | { readonly ok: false; readonly reason: "occupied" | "unknown-slot" };

/** A card declaration consumed by {@link SlotRegistryRuntime.declareCard}. */
export interface SlotCardDecl {
  /**
   * The card's mount marker: `getElementById(id)` is the idempotency probe (header note 1 — a
   * cardId mounts exactly once) and the element that receives `data-card="<id>"`. The id must sit
   * on the card element itself; a guard id on an inner control would stamp the control instead.
   */
  readonly id: string;
  /** Requested slot; the declared fallback chain and rootFallback apply exactly as with pick(). */
  readonly slotId: string;
  /**
   * Dynamic-slot host, only read when `slotId` is not in {@link SLOT_SPECS}: the registry then
   * registers a runtime spec and creates the slot under this selector. A card that carries its own
   * slot parent is a single-file addition — no index.html edit, no second table copy.
   */
  readonly parent?: string;
  /** Dynamic-slot insertion anchor (selector inside `parent`); ignored for known slots. */
  readonly before?: string;
  /** Dynamic-slot class attribute; ignored for known slots. */
  readonly slotClass?: string;
  /** Dynamic-slot area; defaults to `settings` (shell slots only exist in the frozen table). */
  readonly area?: SlotArea;
  /**
   * Recorded per card (header note 2: order is card-level). For a dynamic slot the same value also
   * seeds the runtime spec's order (default: after the frozen table). Insertion position stays the
   * caller's job — build() prepends or appends as the old boilerplate did — so this is a
   * declaration record read back through declared(), never a layout instruction.
   */
  readonly order?: number;
  /**
   * Builds the card into the resolved slot: create the element (id = decl.id), append or insert,
   * bind. Whatever it throws is fenced by declareCard, so it must not swallow its own errors.
   */
  build(slot: unknown): unknown;
}

/**
 * Result of one declareCard call. `mounted:false` always carries a reason; the reason set is
 * exhaustive and test-locked. `already-mounted` is the normal idempotent path, not an error.
 */
export interface SlotDeclareResult {
  readonly mounted: boolean;
  readonly reason?: "already-mounted" | "unknown-slot" | "no-slot" | "build-failed" | "no-card";
}

/** One row of the declaration ledger returned by declared(). */
export interface SlotDeclaredCard {
  readonly id: string;
  readonly slotId: string;
  readonly order?: number;
}

/** Registry instance. The app side depends on this interface, never on the table directly. */
export interface SlotRegistry {
  readonly specs: readonly SlotSpec[];
  spec(id: SlotId): SlotSpec | undefined;
  resolve: SlotResolver;
  claim(claim: SlotClaim): SlotClaimResult;
  occupants(slotId: SlotId): readonly string[];
}

// The data table (single source of truth). index.html ships no slot hosts any more: every entry
// names its host container (`parent`) and the registry creates the div on init, so adding a card to
// a section touches the card's own module (and, for a brand-new section, one row here — or none at
// all when the card declares a dynamic slot).

/**
 * The frozen table of 15 slots. `fallbacks` may only name SlotId members; falling to the #settings
 * root is expressed separately via `rootFallback` (the two fallback semantics differ — merging
 * them into one field leaves the resolver unable to pick the right warning). `parent` is the CSS
 * selector the host div is created under; the selectors stay in the shape the test whitelists
 * (`#settings .set-cat[data-cat=<name>]` or `#rightSidebar .rs-panel[data-rs-panel=<name>]`), so a
 * typo cannot silently point the card into an unrelated container.
 */
export const SLOT_SPECS: readonly SlotSpec[] = [
  {
    id: "setAccountSlot",
    order: 1,
    area: "settings",
    parent: "#settings .set-cat[data-cat=account]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    // 2026-12-06：chat.ts 顶部多了一行 import（排版常量权威），槽位出现位置 130 → 131。
    evidence: "../services/ui/settings/chat.ts:141",
  },
  {
    id: "setAppearanceTopSlot",
    order: 2,
    area: "settings",
    parent: "#settings .set-cat[data-cat=appearance]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    evidence: "../services/ui/settings/appearance.ts:48",
  },
  {
    // The two appearance slots are treated as one landing spot in 5 places: `Theme || Top`.
    id: "setAppearanceThemeSlot",
    order: 3,
    area: "settings",
    parent: "#settings .set-cat[data-cat=appearance]",
    fallbacks: ["setAppearanceTopSlot"],
    rootFallback: false,
    owner: "module",
    evidence: "../services/ui/settings/appearance.ts:75",
  },
  {
    id: "setChatSlot",
    order: 4,
    area: "settings",
    parent: "#settings .set-cat[data-cat=chat]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    evidence: "../services/ui/settings/chat.ts:60",
  },
  {
    // Agent config is its own section; pages without the slot fall back to chat. The anchor is
    // multiAgentCard's slotId line, because the cards now declare their slot where they land.
    id: "setAgentSlot",
    order: 5,
    area: "settings",
    parent: "#settings .set-cat[data-cat=agent]",
    fallbacks: ["setChatSlot"],
    rootFallback: false,
    owner: "module",
    evidence: "../services/ui/settings/agent.ts:47",
  },
  {
    id: "setPersonalizeSlot",
    order: 6,
    area: "settings",
    parent: "#settings .set-cat[data-cat=personalize]",
    fallbacks: ["setAgentSlot"],
    rootFallback: false,
    owner: "module",
    evidence: "../services/ui/settings/chat.ts:240",
  },
  {
    id: "setSkillSlot",
    order: 7,
    area: "settings",
    parent: "#settings .set-cat[data-cat=skill]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    // 2026-11-30 core/data debt wave: the skills card moved into the typed factory; the slot id is
    // declared in card.ts and forwarded by deps.declareCard. The artifact line number moved with it,
    // so the evidence now points at the source of truth (same spelling as the settings cards).
    evidence: "../services/agent/skills/card.ts:286",
  },
  {
    id: "setImageChatSlot",
    order: 8,
    area: "settings",
    parent: "#settings .set-cat[data-cat=image]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    // 2026-11-30 TS-debt wave 3: the card mount moved out of the wiring into the chat-text slice,
    // so the evidence follows it (the wiring is a bare `initChatImageText()` call now).
    evidence: "../services/image/chat-text/card.ts:62",
  },
  {
    // Both image cards (avatar / expressions) mount settingsImageSlot; the page root is the
    // last resort when the slot's host category is missing. Since 2026-11-30 the mount points live
    // in the typed card modules of the image slices, so evidence points there.
    id: "settingsImageSlot",
    order: 9,
    area: "settings",
    parent: "#settings .set-cat[data-cat=image]",
    fallbacks: [],
    rootFallback: true,
    owner: "module",
    evidence: "../services/image/avatar/card.ts:81",
  },
  {
    // The model-key card also falls to the page root when its slot's host category is missing.
    id: "setModelApiSlot",
    order: 10,
    area: "settings",
    parent: "#settings .set-cat[data-cat=modelapi]",
    fallbacks: [],
    rootFallback: true,
    owner: "module",
    evidence: "../services/image/channels-ui/panel.ts:60",
  },
  {
    // The only slot that returns null instead of falling back when its host category is missing.
    id: "settingsVoiceSlot",
    order: 11,
    area: "settings",
    parent: "#settings .set-cat[data-cat=voice]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    evidence: "../services/ui/settings/images.ts:45", // 2026-12-14：deepseek-ready 顶部新增引用使 pick() 下移一行
  },
  {
    id: "setDevSlot",
    order: 12,
    area: "settings",
    parent: "#settings .set-cat[data-cat=dev]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    evidence: "../services/dev/console/card.ts:32",
  },
  {
    id: "setCostSlot",
    order: 13,
    area: "settings",
    parent: "#settings .set-cat[data-cat=advanced]",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    evidence: "../services/ui/cost-log/card.ts:60",
  },
  {
    // The mobile shell moves the whole right sidebar into its console, so the slot travels with its
    // panel. The host div is created by the registry before #agentEmptyHint; the mount logic is the
    // agent-mode orchestrator module.
    id: "agentConsoleSlot",
    order: 14,
    area: "shell",
    parent: "#rightSidebar .rs-panel[data-rs-panel=fishbowl]",
    before: "#agentEmptyHint",
    className: "sidebar-slot",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    evidence: "../core/slot-registry.ts:612",
  },
  {
    // The mobile shell moves this slot (inside #rightSidebar) into the console; body is no longer
    // a fallback host. Created by the registry before #fishbowlEmptyHint.
    id: "fishbowlSlot",
    order: 15,
    area: "shell",
    parent: "#rightSidebar .rs-panel[data-rs-panel=chat]",
    before: "#fishbowlEmptyHint",
    className: "sidebar-slot",
    fallbacks: [],
    rootFallback: false,
    owner: "module",
    evidence: "../core/slot-registry.ts:612",
  },
];

/** Document-order id list. Assembly, gates and generators take ids from here; never copy a second list. */
export const SLOT_IDS: readonly SlotId[] = SLOT_SPECS.map(function (s) {
  return s.id;
});

// Inventory of index.html's inline scripts (read line by line after the α2 pass, not guessed).
//
// Why it exists: after α2 the page still carried 17 business inline scripts plus the boot line.
// The acceptance for the slot work is "all getElementById('*Slot') calls resolve through the
// registry", and the mounts for agentConsoleSlot / fishbowlSlot are exactly in those inline
// blocks — so before extracting them, there must be a table of which slots each one touches and
// whether it can move into the boot manifest.
//
// Evidence style (line numbers rot, literals do not): each inline is located by an `anchor`, a
// stable literal from its body that the test must find exactly once in index.html; `line` is only
// a human-readable snapshot.
//
// Extraction rules that were applied: mid-page inline blocks mount to the head or tail of the
// boot manifest so they still see an equal-or-larger DOM with relative order preserved; the
// three head guards (inline-0/1/2) write html data-* / classes before first paint and must stay
// synchronous in <head> — moving them into the manifest would run them after first paint.
export interface InlineScriptSpec {
  /** Sequence number in writing order (the boot line itself is the 11th inline, not listed). */
  readonly id: string;
  /** Stable body literal: the test reads index.html and must find it exactly once. */
  readonly anchor: string;
  /** Line-number snapshot taken after α2; drifts, human-readable only. */
  readonly line: number;
  readonly role: string;
  /** Slots this script mounts into (write side). */
  readonly mounts: readonly SlotId[];
  /** Slots it only observes / tabs / relocates (read side, mounts nothing). */
  readonly observes: readonly SlotId[];
  /** Implicit global it creates (no `window.` assignment, invisible to check-load-order; registered by hand here). */
  readonly createsGlobal?: string;
  /** Whether it must run synchronously at its current position (head-guard class). */
  readonly positionSensitive: boolean;
  /** Whether it can safely move into the boot manifest. */
  readonly externalizable: boolean;
  /** Where it landed after extraction (path relative to public/); undefined for the guards. */
  readonly externalizedAs?: string;
  readonly note?: string;
}

export const INDEX_INLINE_SCRIPTS: readonly InlineScriptSpec[] = [
  {
    id: "inline-0",
    anchor: 'var ALLOWED = unlocked ? { glass: 1, lumen: 1, candle: 1 } : { glass: 1, lumen: 1 };',
    line: 481,
    role: "头部守卫：URL 参数旗标（预览/调试形态）→ html 类",
    mounts: [],
    observes: [],
    positionSensitive: true,
    externalizable: false,
    note: "必须在首绘前同步执行，留在 head",
  },
  {
    id: "inline-1",
    anchor: "ls.getItem('cfw_hide_msg_actions_v1')",
    line: 514,
    role: "头部守卫：localStorage 主题/强调色早设（防主题闪跳）",
    mounts: [],
    observes: [],
    positionSensitive: true,
    externalizable: false,
    note: "必须在首绘前同步执行，留在 head",
  },
  {
    id: "inline-2",
    anchor: "cfw_left_collapsed_v1') === '1' && !window.matchMedia",
    line: 553,
    role: "头部守卫：壳环境即时判定（Tauri/WebView scheme）",
    mounts: [],
    observes: [],
    positionSensitive: true,
    externalizable: false,
    note: "1 行，必须在首绘前同步执行，留在 head",
  },
  {
    id: "inline-3",
    anchor: "createVersionPainter({",
    line: 1273,
    role: "顶栏版本号绘制（appVersionTag / appVersionTagHome）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/version-painter.js",
    note: "2026-11-17 服务层搬迁：源=services/ui/version-painter.ts，接线 tooling/l0/wiring；只读顶栏节点，均在 boot 之前",
  },
  {
    id: "inline-4",
    anchor: "createFooterKeeper({",
    line: 1306,
    role: "设置页 footer 版本与 settingsBtn 联动",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/settings-footer-keeper.js",
    note: "2026-11-17 服务层搬迁：源=services/ui/settings-footer-keeper.ts，接线在 tooling/l0/wiring；触碰节点 settings/settingsFooter/settingsBtn 均在 boot 之前",
  },
  {
    id: "inline-6",
    anchor: "createLeftSidebarToggle({",
    line: 1441,
    role: "左栏开关（menuToggle / backdrop / sidebarCloseBtn）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/left-sidebar-toggle.js",
    note: "2026-11-17 服务层搬迁：源=services/ui/left-sidebar-toggle.ts，接线 tooling/l0/wiring；触碰节点 962–1078，均在 boot 之前",
  },
  {
    id: "inline-7",
    anchor: "function refresh(){",
    line: 1469,
    role: "同步状态指示器格式化与轮换（syncStatusIndicator）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/sync-indicator.js",
    note: "触碰节点 1108，在 boot 之前",
  },
  {
    id: "inline-8",
    anchor: "getElementById(\"rightSidebar\")",
    line: 1538,
    role: "右栏 tab 控制器：活动/群聊/图像三栏切换 + fishbowlSlot 变化观察",
    mounts: [],
    observes: ["fishbowlSlot", "agentConsoleSlot"],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/right-sidebar-tabs.js",
    note: "2026-11-16 迁 services 时去掉了隐式全局 agentConsoleSlot：inline-17 自己 getElementById 赋值，从未读过那个全局；触碰节点 1330/1351/1361 均在 boot 之前",
  },
  {
    id: "inline-9",
    anchor: "function ctaPlan(",
    line: 1602,
    role: "群聊空态引导按钮（wgConsoleBuildBtn / fishbowlEmptyHint）",
    mounts: [],
    observes: ["fishbowlSlot"],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/fishbowl-cta.js",
    note: "触碰节点 1357/1362，在 boot 之前",
  },
  {
    id: "inline-10",
    anchor: "navigator.serviceWorker.register('/service-worker.js'",
    line: 1628,
    role: "serviceWorker 注册（window load 之后）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "js/text/boot/sw-register.js",
  },
  {
    id: "inline-12",
    anchor: "function syncThinkEffort(){",
    line: 1640,
    role: "思考档位归一映射（low/medium/high 别名表，DOMContentLoaded 后生效）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/think-level-map.js",
    note: "DCL 守卫，位置无关",
  },
  {
    id: "inline-13",
    anchor: "createAndroidMark({",
    line: 1686,
    role: "Android 壳标记（html 类）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/android-mark.js",
    note: "2026-11-17 服务层搬迁：源=services/ui/android-mark.ts，接线 tooling/l0/wiring；只写 documentElement，位置无关",
  },
  {
    id: "inline-14",
    anchor: "getElementById('ownchatWelcome')",
    line: 1707,
    role: "欢迎屏/首日问候（ownchatWelcome / owGreeting）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/welcome-greeting.js",
    note: "触碰节点 1120/1123，在 boot 之前",
  },
  {
    id: "inline-15",
    // 2026-12-06：原先外置到 services/ui/settings-nav-init.js。那份实现与
    // services/ui/settings/page.ts 的 initCatNav 是同一件事的两套（各自绑 .scn-item 点击、
    // 各自写 cfw_settings_cat_v1、各自复位滚动），本次合并进 initCatNav 并删除该产物。
    // 归属因此转到 settings.js 产物：锚点按那边的真实写法（dom.q 包装）重新登记，仍恰好命中一次。
    anchor: "dom.q(dom.doc, \".settings-cat-nav\")",
    line: 1732,
    role: "设置页分类导航 init（横屏渐隐/scroll-snap，DCL 后生效）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/settings.js",
    note: "DCL 守卫；分类导航节点在 591 行。2026-12-06 已并入 settings/page.ts 的 initCatNav（原 settings-nav-init.js 删除）",
  },
  {
    id: "inline-16",
    anchor: "createOrphanObserver({",
    line: 1759,
    role: "设置孤儿卡兜底观察器：谁往 #settings 根 append 就搬进 settingsImageSlot",
    mounts: [],
    observes: ["settingsImageSlot"],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/settings-orphan-observer.js",
    note: "2026-11-17 服务层搬迁：源=services/ui/settings-orphan-observer.ts，接线 tooling/l0/wiring；观察器须在业务模块挂卡之前就位（boot 清单头部段不变）；SKIP_IDS 里的 settingsFooter 与 footer-keeper 的搬移目标相扣，两件锁互为护栏",
  },
  {
    id: "inline-17",
    anchor: "function safeInit(){ if (_agentInited) return; _agentInited = true; init(); }",
    line: 1799,
    role: "Agent 模式编排器：控制台挂载（agentConsoleSlot||fishbowlSlot）、断点自愈、外部设置同步",
    mounts: ["agentConsoleSlot"],
    observes: ["fishbowlSlot"],
    createsGlobal: "agentConsoleSlot",
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/agent-mode-orchestrator.js",
    note: "init 有 DCL 守卫 + 400ms 兜底，位置无关；但必须排在 boot 清单里 agent-console.js 之后（读 __agentConsole）；与 inline-8 共用隐式全局 agentConsoleSlot，二者相对顺序必须保持",
  },
  {
    id: "inline-18",
    anchor: "getElementById('sidebarCollapseBtn')",
    line: 2063,
    role: "桌面侧栏折叠按钮（sidebarCollapseBtn）",
    mounts: [],
    observes: [],
    positionSensitive: false,
    externalizable: true, externalizedAs: "services/ui/sidebar-collapse.js",
    note: "触碰节点 971，在 boot 之前",
  },
];

// ── Runtime (emitted into public/shared/core/slot-registry.js) ────────────────────────────────
// The classic product used to be a hand-written twin carrying its own SPECS table; that second
// copy could drift silently because nothing compared the two. The runtime now lives here and the
// product is generated, so the table has exactly one home.

/** Ports: presence probe plus the DOM lookups; the wiring owns `document`. */
export interface SlotRuntimePorts {
  /** `!!document.getElementById(id)`. */
  present(id: string): boolean;
  /** `document.getElementById(id)`; `null` when absent. */
  byId(id: string): unknown;
  /** `document.querySelector(selector)`; host containers (`parent`) and `before` anchors. */
  bySelector(selector: string): unknown;
  /**
   * `parent.insertBefore(child, ref)`; appends when `ref` is absent or not a child of `parent`.
   * Used by ensureSlot to create a host at its original document position.
   */
  insertBefore(parent: unknown, child: unknown, ref: unknown): void;
  /** The `#settings` root used by `rootFallback` slots. */
  root(): unknown;
  /**
   * `document.createElement(tag)` — host slots and fence cards. The wiring owns `document`,
   * so the runtime never names it; the same rule that keeps resolution testable without a DOM.
   */
  make(tag: string): unknown;
  /** `el.setAttribute(name, value)`; a no-op on a non-element handle, never a throw. */
  setAttr(el: unknown, name: string, value: string): void;
  /** `el.textContent = value`; fence messages go in as text, never as HTML. */
  text(el: unknown, value: string): void;
  /** `parent.appendChild(child)`. */
  append(parent: unknown, child: unknown): void;
  /** `el.remove()`; retires a previous fence card when the real card mounts. */
  drop(el: unknown): void;
}

/** Resolution with plain strings: the runtime never sees the SlotId union at run time. */
export interface RuntimeResolution {
  readonly requested: string;
  readonly host: string;
  readonly via: readonly string[];
  readonly root: boolean;
}

/**
 * A spec as the runtime sees it: the frozen table rows plus dynamic rows whose id is a plain string
 * (a card-declared slot with no SlotId union member). `specs`/`SLOT_IDS` stay the frozen 15 — this
 * wider view is what `spec()` answers with and what `dynamicSpecs()` lists.
 */
export type RuntimeSlotSpec = Omit<SlotSpec, "id"> & { readonly id: string };

/** Claim verdict for the runtime (mirrors {@link SlotClaimResult} without the union narrowing). */
export interface RuntimeClaimResult {
  readonly ok: boolean;
  readonly reason?: "occupied" | "unknown-slot";
}

/** What the wiring assigns to `window.slotRegistry`. */
export interface SlotRegistryRuntime {
  readonly specs: readonly SlotSpec[];
  spec(id: string): RuntimeSlotSpec | undefined;
  resolve(requested: string, presentFn?: (id: string) => boolean): RuntimeResolution | null;
  get(id: string, presentFn?: (id: string) => boolean): unknown;
  pick(id: string): unknown;
  /**
   * Create `id`'s host div under its declared `parent` when the DOM does not have it yet. Returns
   * false when the spec is unknown or the parent is missing — the latter is the "this page has no
   * such section" case, which keeps fallbacks/rootFallback meaningful.
   */
  ensureSlot(id: string): boolean;
  claim(claim: { readonly cardId: string; readonly slotId: string }): RuntimeClaimResult;
  occupants(slotId: string): readonly string[];
  /**
   * Mount API: pick + claim + idempotent DOM probe + build(), with the build fenced. Idempotent by
   * the `getElementById(decl.id)` probe — a second call is `already-mounted`, not an error.
   */
  declareCard(decl: SlotCardDecl): SlotDeclareResult;
  /** The declaration ledger in first-declare order: the rollout's "which cards moved over" view. */
  declared(): readonly SlotDeclaredCard[];
  /** Runtime-only specs registered through declareCard's `parent`, in registration order (read-only view). */
  dynamicSpecs(): readonly RuntimeSlotSpec[];
}

/**
 * Build the registry runtime. Resolution walks the declared fallback chain (longest observed: two
 * hops); a slot with `rootFallback` lands on `#settings`, which is a different semantic from
 * "fall through to another slot" and therefore reported as `root: true`.
 * @param ports - presence probe and DOM lookups from the wiring.
 * @returns The object the wiring assigns to `window.slotRegistry`.
 */
export function createSlotRegistry(ports: SlotRuntimePorts): SlotRegistryRuntime {
  const index: Map<string, RuntimeSlotSpec> = new Map();
  const dynamic: RuntimeSlotSpec[] = [];
  for (let i = 0; i < SLOT_SPECS.length; i++) index.set(SLOT_SPECS[i].id, SLOT_SPECS[i]);
  const claims: Map<string, string> = new Map();
  // Mount-API state. fences: cardId → the fence card currently standing in for it (element handles
  // are kept here so a successful mount can retire the fence without a document query). declared:
  // the first-declare ledger. flagged: ids whose no-slot / no-card condition already logged — the
  // settings host re-runs mount functions on re-init, so these stay once-per-condition, not spam.
  const fences: Map<string, unknown> = new Map();
  const declaredCards: SlotDeclaredCard[] = [];
  const flagged: Set<string> = new Set();

  /**
   * Create one host div under the spec's `parent`. The guard ladder is the contract: an existing
   * element wins; an unknown id or a missing parent creates nothing (fallbacks keep their meaning);
   * a page whose wiring does not expose selector/create ports (vm harnesses) silently skips.
   */
  function ensureSlot(id: string): boolean {
    if (ports.present(id)) return true;
    const spec = index.get(id);
    if (spec === undefined) return false;
    if (typeof ports.bySelector !== "function" || typeof ports.make !== "function" || typeof ports.setAttr !== "function") return false;
    const parent = ports.bySelector(spec.parent);
    if (!parent) return false;
    const el = ports.make("div");
    ports.setAttr(el, "id", id);
    if (spec.className !== undefined) ports.setAttr(el, "class", spec.className);
    const anchor = spec.before === undefined ? null : ports.bySelector(spec.before);
    if (typeof ports.insertBefore === "function") ports.insertBefore(parent, el, anchor);
    else ports.append(parent, el);
    return ports.present(id);
  }

  /** Create the requested slot and every declared fallback in order; missing parents are skipped. */
  function ensureChain(id: string): void {
    let cur = id;
    const seen: Set<string> = new Set();
    for (let depth = 0; depth < 16; depth++) {
      if (seen.has(cur)) return;
      seen.add(cur);
      ensureSlot(cur);
      const spec = index.get(cur);
      if (spec === undefined || spec.fallbacks.length === 0) return;
      cur = spec.fallbacks[0];
    }
  }

  function resolve(requested: string, presentFn?: (id: string) => boolean): RuntimeResolution | null {
    const has = presentFn === undefined ? ports.present : presentFn;
    const via: string[] = [requested];
    let cur = requested;
    for (let depth = 0; depth < 16; depth++) {
      if (has(cur)) return { requested: requested, host: cur, via: via.slice(), root: false };
      const spec = index.get(cur);
      if (spec === undefined) return null;
      if (spec.fallbacks.length > 0) {
        via.push(spec.fallbacks[0]);
        cur = spec.fallbacks[0];
        continue;
      }
      if (spec.rootFallback) return { requested: requested, host: requested, via: via.slice(), root: true };
      return null;
    }
    return null; // chain longer than the cap means the table loops; the source lock catches it
  }

  function get(id: string, presentFn?: (id: string) => boolean): unknown {
    // Only the default probe owns the DOM: a caller-supplied presence probe is a pure test seam and
    // must not make resolution mutate the page.
    if (presentFn === undefined) ensureChain(id);
    const r = resolve(id, presentFn);
    if (r === null) return null;
    if (r.root) return ports.root();
    return ports.byId(r.host);
  }

  function claim(c: { readonly cardId: string; readonly slotId: string }): RuntimeClaimResult {
    if (index.get(c.slotId) === undefined) return { ok: false, reason: "unknown-slot" };
    if (claims.get(c.cardId) !== undefined) return { ok: false, reason: "occupied" };
    claims.set(c.cardId, c.slotId);
    return { ok: true };
  }

  function occupants(slotId: string): readonly string[] {
    const out: string[] = [];
    claims.forEach(function (value: string, key: string) {
      if (value === slotId) out.push(key);
    });
    return out;
  }

  /** One-error-one-log helper: same card + same condition never repeats (re-init re-runs mounts). */
  function flagOnce(id: string, kind: string, detail: string): void {
    const key = id + ":" + kind;
    if (flagged.has(key)) return;
    flagged.add(key);
    console.error('[slot-registry] card "' + id + '" ' + detail);
  }

  /**
   * The visible placeholder card for a failed build. Low-key on purpose: a dashed muted border,
   * small text, the card id and the error message — diagnostics for the owner, not an alarm for
   * the user. The message goes in through ports.text (textContent), never through HTML.
   */
  function fenceCard(decl: SlotCardDecl, message: string): unknown {
    const prev = fences.get(decl.id);
    if (prev !== undefined) {
      ports.drop(prev);
      fences.delete(decl.id);
    }
    const card = ports.make("div");
    ports.setAttr(card, "class", "card slot-card-error");
    ports.setAttr(card, "data-card", decl.id);
    ports.setAttr(card, "id", decl.id + ":error");
    const title = ports.make("div");
    ports.setAttr(title, "class", "slot-card-error-title");
    ports.text(title, "卡片加载失败");
    const body = ports.make("div");
    ports.setAttr(body, "class", "slot-card-error-msg");
    ports.text(body, "卡片 " + decl.id + " 渲染时出错：" + message + "。其它功能不受影响，重试或刷新页面可再试一次。");
    ports.append(card, title);
    ports.append(card, body);
    fences.set(decl.id, card);
    return card;
  }

  /**
   * Register a runtime spec for a card-declared slot. The frozen table and SLOT_IDS stay the 15
   * known slots — this is the single-file path for a card that brings its own section: the card
   * names `parent`/`before`, the registry owns the host div, and a new page only needs the card's
   * module. Only declareCard reaches this, and only when `parent` is present.
   */
  function registerDynamic(decl: SlotCardDecl, parent: string): RuntimeSlotSpec {
    const spec: RuntimeSlotSpec = {
      id: decl.slotId,
      order: decl.order === undefined ? SLOT_SPECS.length + dynamic.length + 1 : decl.order,
      area: decl.area === undefined ? "settings" : decl.area,
      parent: parent,
      before: decl.before,
      className: decl.slotClass,
      fallbacks: [],
      rootFallback: false,
      owner: "module",
      evidence: "runtime:declareCard",
    };
    dynamic.push(spec);
    index.set(spec.id, spec);
    return spec;
  }

  function declareCard(decl: SlotCardDecl): SlotDeclareResult {
    // Ledger first, regardless of outcome: declared() must show every card that moved over.
    let seen = false;
    for (let i = 0; i < declaredCards.length; i++) {
      if (declaredCards[i].id === decl.id) { seen = true; break; }
    }
    if (!seen) {
      const row: { id: string; slotId: string; order?: number } = { id: decl.id, slotId: decl.slotId };
      if (decl.order !== undefined) row.order = decl.order;
      declaredCards.push(row);
    }

    if (index.get(decl.slotId) === undefined) {
      if (decl.parent === undefined) {
        flagOnce(decl.id, "unknown-slot", 'declares into unknown slot "' + decl.slotId + '" and names no parent — the id is neither in SLOT_IDS nor declared by a card');
        return { mounted: false, reason: "unknown-slot" };
      }
      // Dynamic slot: parent present is the license to register + create; a missing parent is
      // handled below by the normal no-slot path (rootFallback stays false for dynamic slots).
      ensureSlot(registerDynamic(decl, decl.parent).id);
    }
    // Idempotency probe = header note 1 verbatim: the DOM id is the only "already mounted" truth.
    if (ports.byId(decl.id)) return { mounted: false, reason: "already-mounted" };
    const slot = get(decl.slotId);
    if (!slot) {
      flagOnce(decl.id, "no-slot", 'slot "' + decl.slotId + '" is missing and no fallback fired — the old boilerplate would have dropped it silently');
      return { mounted: false, reason: "no-slot" };
    }
    try {
      decl.build(slot);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      ports.append(slot, fenceCard(decl, message));
      console.error('[slot-registry] card "' + decl.id + '" failed to mount in "' + decl.slotId + '": ' + message, err);
      return { mounted: false, reason: "build-failed" };
    }
    const el = ports.byId(decl.id);
    if (!el) {
      flagOnce(decl.id, "no-card", 'build ran without throwing but getElementById("' + decl.id + '") still misses — the card vanished silently, header note 1 contract broken');
      return { mounted: false, reason: "no-card" };
    }
    ports.setAttr(el, "data-card", decl.id);
    const standing = fences.get(decl.id);
    if (standing !== undefined) {
      ports.drop(standing);
      fences.delete(decl.id);
    }
    // Claim only on success, so occupants() lists cards that are really in the DOM. The DOM probe
    // above already guarantees mount-once; a stale "occupied" verdict (claim left behind by a
    // previous fence cycle) must not block the re-mount, hence the verdict is deliberately ignored.
    claim({ cardId: decl.id, slotId: decl.slotId });
    return { mounted: true };
  }

  function declared(): readonly SlotDeclaredCard[] {
    return declaredCards.slice();
  }

  function dynamicSpecs(): readonly RuntimeSlotSpec[] {
    return dynamic.slice();
  }

  // Known slots are created once, in table order, so every section keeps the ordering the index
  // markup used to carry (appearance Top before Theme, image chat slot before settingsImageSlot)
  // and parse-time readers (right-sidebar tabs, orphan observer) see the hosts they query.
  const byOrder = SLOT_SPECS.slice().sort(function (a, b) { return a.order - b.order; });
  for (let i = 0; i < byOrder.length; i++) ensureSlot(byOrder[i].id);

  return {
    specs: SLOT_SPECS,
    spec: function (id: string) { return index.get(id); },
    resolve: resolve,
    get: get,
    pick: function (id: string) { return get(id); },
    ensureSlot: ensureSlot,
    claim: claim,
    occupants: occupants,
    declareCard: declareCard,
    declared: declared,
    dynamicSpecs: dynamicSpecs,
  };
}
