/* tooling/bundles/mobile-shell/icons.ts
 * ─────────────────────────────────────────────────────────────────────
 * 壳里出现的全部内联 SVG 路径：底栏三枚图标、页头关闭键、沙盘卡片按类型的图标。
 *
 * 图标是「这一面是什么性质」的最短表达，所以和文案放在一起而不是散在 build / 卡片模板里：
 * 底栏图标表达页面性质（对话 = 气泡、沙盘 = 摆东西的台面、控制台 = 调节滑杆），
 * 卡片图标表达内容形态（地图 / 挂载页 / 图片 / 文档）。
 * ─────────────────────────────────────────────────────────────────────
 */

/** 底栏图标：键与底栏的 data-page / data-panel 同名。 */
export const ICONS: Record<"chat" | "work" | "console", string> = {
  // 对话：单气泡
  chat: '<path d="M20.5 11.3a7.7 7.7 0 0 1-11 6.96L4 19.5l1.26-5.34A7.7 7.7 0 1 1 20.5 11.3z"/>',
  // 沙盘：等距台面 + 分格 —— 地图、挂载页、图片、文档都摆在这个面上
  work: '<path d="M3 8.5l9-4 9 4-9 4z"/><path d="M3 8.5v7l9 4 9-4v-7"/><path d="M12 12.5v7"/><path d="M7.5 10.4l4.5 2 4.5-2"/>',
  // 控制台：三根滑杆（活动 / 群聊 / 状态的调节面，不是展示面）
  console: '<path d="M4 7h16M4 12h16M4 17h16"/><circle cx="9" cy="7" r="2.1"/><circle cx="15" cy="12" r="2.1"/><circle cx="8" cy="17" r="2.1"/>',
};

/** 关闭按钮（与顶栏 .iconbtn 同款 34×34 / 9px，见 CSS .sh-close）。 */
export const CLOSE_ICON =
  '<svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
  'stroke-width="1.9" stroke-linecap="round" aria-hidden="true"><path d="M6 6l12 12M18 6L6 18"/></svg>';

/** 卡片图标：按内容形态选一枚，未知形态落到「挂载页」。 */
export const KIND_ICON: Record<string, string> = {
  map: ICONS.work,
  mount: '<rect x="4" y="3.5" width="16" height="17" rx="2"/><path d="M8 8h8M8 12h8M8 16h5"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="2"/><circle cx="9" cy="10" r="1.6"/><path d="M4 17l5-4 4 3 3-2 4 3"/>',
  doc: '<path d="M6 3h8l4 4v14H6z"/><path d="M14 3v4h4M9 12h6M9 16h6"/>',
};
