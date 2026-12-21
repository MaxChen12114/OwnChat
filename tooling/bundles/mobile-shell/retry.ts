/* tooling/bundles/mobile-shell/retry.ts
 * ─────────────────────────────────────────────────────────────────────
 * 画布补契约的轮询策略。
 *
 * 为什么不写在 panel.ts 里：壳前移到 slot-registry 之后（2026-12-16 第二刀），panelSvc 由
 * runtimeCore 在 db/transport 就绪后才挂载，慢设备上 10s 级也可能；「晚到 10s 仍能补上」
 * 必须能被机械验证，而不是只能拿真机等。这里只留纯决策，panel.ts 负责计时器。
 *
 * 规则：window.load 之前不计预算（页面自己都没 load，panelSvc 不可能更晚）；load 之后
 * 给 60 次 × 500ms = 30 秒。成功后 panel.ts 自己停止。
 * ─────────────────────────────────────────────────────────────────────
 */

/** 轮询间隔（毫秒）。 */
export const PANEL_PATCH_INTERVAL_MS = 500;

/** window.load 之后的轮询次数上限；× 500ms = 30s。 */
export const PANEL_PATCH_TRIES_AFTER_LOAD = 60;

/**
 * 还要不要继续轮询。
 * @param readyState - `document.readyState`
 * @param tries - window.load 之后已经消耗的轮询次数
 */
export function keepPolling(readyState: string, tries: number): boolean {
  if (readyState !== "complete") return true;
  return tries < PANEL_PATCH_TRIES_AFTER_LOAD;
}
