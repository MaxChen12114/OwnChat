/**
 * Chat typography rules: the one place that decides the allowed ranges for font size, the font
 * family sanity limits, and the text-effect whitelist.
 *
 * Why this file exists (2026-12-06): the same three settings used to be defined in five places with
 * two different answers, and the disagreement was a live bug rather than a tidiness complaint:
 *
 *   `cfw_chat_font_size_v1` had THREE range declarations
 *     · public/index.html head script ......... 12–28   (wrote --chat-font-size)
 *     · services/ui/settings.ts normalize ..... 12–22, out-of-range → 13
 *     · services/ui/settings/chat.ts slider ... min=12 max=22
 *   Setting 28 rendered at 28px, then the panel showed 13 and wrote 13 back on the next open.
 *   The user sees their font size silently change; nothing errors.
 *
 *   `cfw_chat_font_family_v1` had four declarations (head script, chat-appearance.ts twice,
 *   settings.ts key table) and `cfw_chat_text_fx_v1` had three whitelists (head script,
 *   chat-appearance.ts, settings/page.ts).
 *
 * The range is 12–22. That is what the slider and the panel always offered; the head script's 28
 * was a historical value with nothing behind it — widening the UI to 28 would change what every
 * user's slider can reach, which is a product decision, not a deduplication.
 *
 * How the head script stays in sync without importing: it cannot import anything (it runs
 * synchronously inside <head> before any script has loaded, and its whole job is to avoid a flash
 * of the wrong typography), so the values reach it as generated literals. `tooling/l0/build.mjs`
 * reads THIS file and rewrites the four numbers inside the head guard whenever they change; the
 * `chat-typography` marker comment next to them is what it looks for. Editing this file is
 * therefore enough — test/chat-typography-single-source.test.mjs fails if the page and this file
 * disagree.
 * @module services/ui/chat-appearance-rules
 */

/**
 * 关于拼进产物后的时序（重要）：本文件作为 SOURCE_PARTS 片段，被拼在宿主**之后**
 * （发射器约定的顺序是「宿主 + 片段」）。宿主 `chat-appearance.ts` 在装载时立刻调用
 * `createChatAppearance()`，那一刻片段里的顶层 `const` 还在 TDZ 里 —— 直接读会抛
 * 「Cannot access 'X' before initialization」。所以宿主侧一律经下面这几个**函数**取值：
 * 函数体要到真正使用时才执行，那时整个 IIFE 已经求值完毕。常量本身仍导出，供 TS 侧
 * 静态引用与门禁解析。
 */

/**
 * The chat font size. `min`/`max` are the slider's bounds AND the clamp applied to stored values,
 * so a value written by an older build (or by hand) cannot land outside the UI's own range.
 *
 * 2026-12-08: 默认值 13 → 17；2026-12-11: 17 → 18（所有者要求正文再重一档，区间与滑块不变）。
 */
export const CHAT_FONT_SIZE = { key: "cfw_chat_font_size_v1", min: 12, max: 22, fallback: 18 } as const;

/**
 * The chat font family. `maxLen` matches the `maxlength` on the custom-font input; `sanitize`
 * strips control characters and the four CSS metacharacters so a pasted value cannot break out of
 * a `font-family` declaration.
 */
export const CHAT_FONT_FAMILY = { key: "cfw_chat_font_family_v1", maxLen: 200, fallback: "" } as const;

/** The text effect. Anything outside `values` is not a mode this build can render. */
export const CHAT_TEXT_FX = { key: "cfw_chat_text_fx_v1", values: ["off", "soft", "strong"], fallback: "off" } as const;

/** 上面三个常量在 IIFE 里的求值顺序晚于宿主；这些访问器把读取推迟到调用时（见文件头说明）。 */
export function chatFontSizeRule(): typeof CHAT_FONT_SIZE { return CHAT_FONT_SIZE; }
export function chatFontFamilyRule(): typeof CHAT_FONT_FAMILY { return CHAT_FONT_FAMILY; }
export function chatTextFxRule(): typeof CHAT_TEXT_FX { return CHAT_TEXT_FX; }

/** Clamped font size: anything unparsable or out of range becomes `fallback`. */
export function normalizeFontSize(raw: unknown): number {
  // 经访问器读，避免宿主在装载期（片段尚未求值时）读到 TDZ。
  const r = chatFontSizeRule();
  const n = parseInt(String(raw ?? ""), 10);
  return n >= r.min && n <= r.max ? n : r.fallback;
}

/**
 * Sanitised font family: trims, drops control characters and `; { } < >`, then caps the length.
 * Shared by the appearance runtime and the settings panel so a value can only be stored in the one
 * shape both of them can read back.
 */
export function sanitizeFontFamily(raw: unknown): string {
  const r = chatFontFamilyRule();
  const s = String(raw == null ? "" : raw).trim();
  if (!s) return r.fallback;
  return s
    .replace(/[\u0000-\u001f\u007f]/g, "")
    .replace(/[;{}<>]/g, "")
    .slice(0, r.maxLen)
    .trim();
}

/** Whitelisted text effect; unknown values fall back rather than reaching the renderer. */
export function normalizeTextFx(raw: unknown): string {
  const r = chatTextFxRule();
  const v = String(raw ?? "");
  return (r.values as readonly string[]).indexOf(v) >= 0 ? v : r.fallback;
}
