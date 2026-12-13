/**
 * Chat typography: the font family and the subtle text effect, both per device.
 *
 * Scope is deliberately narrow — it writes `--chat-font-family` and `data-text-fx` on `<html>` and
 * nothing else. Bubbles are not touched and `app.js` is not involved; the settings page only fills its
 * controls from the same constants.
 *
 * The font name comes from user input, so it is sanitised down to something that can only be a CSS
 * `font-family` value: control characters and `; { } < >` are stripped and the result is capped. That
 * is an injection boundary, not tidiness — a stray `;` would let the value escape the declaration.
 *
 * Every function takes an optional `doc` so a caller (and the test) can target a specific document;
 * it falls back to the one supplied by {@link ChatAppearanceEnv}.
 *
 * Lock: `test/chat-appearance.test.mjs` (assertions unchanged).
 * @module services/ui/chat-appearance
 */

import { chatFontFamilyRule, chatTextFxRule } from "./chat-appearance-rules";

export interface AppearanceRoot {
  style?: { setProperty(name: string, value: string): void; removeProperty(name: string): void };
  setAttribute?(name: string, value: string): void;
  removeAttribute?(name: string): void;
}

export interface AppearanceDoc {
  documentElement: AppearanceRoot | null;
}

export interface AppearanceEnv {
  storage: {
    getItem(key: string): string | null;
    setItem(key: string, value: string): void;
    removeItem(key: string): void;
  };
  doc: AppearanceDoc | null;
}

export interface FontPreset {
  value: string;
  label: string;
}

export interface ChatAppearanceApi {
  LS_FONT: string;
  LS_FX: string;
  FX: Record<string, string>;
  PRESETS: FontPreset[];
  MAX_FONT_LEN: number;
  sanitizeFont(value: unknown): string;
  readFont(): string;
  readFx(): string;
  presetFor(font: unknown): FontPreset | null;
  applyFont(font: unknown, doc?: AppearanceDoc | null): void;
  applyFx(fx: unknown, doc?: AppearanceDoc | null): void;
  setFont(font: unknown): string;
  setFx(fx: unknown): string;
  applyAll(doc?: AppearanceDoc | null): void;
}

// 2026-12-06：key、字长上限、特效白名单都改读 chat-appearance-rules.ts 的单一权威。
// 这里曾各自写死一份（key 两处、白名单三处），设置面板换一处值就会与本模块读的形态不一致。
//
// 为什么用 getter 而不是 `const X = chatFontFamilyRule().key`：本文件是宿主，权威是它的
// SOURCE_PARTS 片段，发射器把片段拼在宿主**之后**。宿主在装载时立刻 createChatAppearance()，
// 那一刻片段里的 const 还在 TDZ —— 模块顶层的求值同样是「装载时」，所以顶层 const 一样会炸
// （实测：Cannot access 'CHAT_FONT_FAMILY' before initialization）。
// getter 把读取推迟到属性被访问时，那时整个 IIFE 早已求值完毕。
const APPEARANCE_FX: Record<string, string> = { off: "无", soft: "轻", strong: "强" };

/** 见上方说明：这三个值必须延迟到访问时读，不能写成顶层 const。 */
const appearanceKeys = {
  get font(): string { return chatFontFamilyRule().key; },
  get fx(): string { return chatTextFxRule().key; },
  get maxFontLen(): number { return chatFontFamilyRule().maxLen; },
};

/** The same list the settings dropdown renders, so the two never drift. */
/**
 * The default sans stack every preset must end with. A preset that ends in the bare generic
 * `serif` makes a phone without the named CJK face fall back to Times, which is why the old
 * serif presets turned into an unreadable Latin serif on mobile. The stack below is the same one
 * `--chat-font-family` falls back to in styles.css (`:root`), duplicated here because the preset
 * has to be a complete, self-contained `font-family` value.
 */
const DEFAULT_SANS_STACK = '"PingFang SC", "Hiragino Sans GB", "Microsoft YaHei", sans-serif';

/** The same list the settings dropdown renders, so the two never drift. */
const APPEARANCE_PRESETS: FontPreset[] = [
  { value: "", label: "系统默认（苹方/微软雅黑）" },
  { value: DEFAULT_SANS_STACK, label: "圆体（PingFang）" },
  { value: '"Noto Serif SC", "Source Han Serif SC", "SimSun", "Songti SC", ' + DEFAULT_SANS_STACK, label: "宋体（Noto Serif）" },
  { value: '"Kaiti SC", "STKaiti", KaiTi, ' + DEFAULT_SANS_STACK, label: "楷体（Kaiti）" },
  { value: "FangSong, STFangsong, " + DEFAULT_SANS_STACK, label: "仿宋（FangSong）" },
  { value: "ui-monospace, SFMono-Regular, Menlo, Consolas, monospace", label: "等宽（Monospace）" },
];

function text(value: unknown): string {
  return value == null ? "" : typeof value === "string" ? value : String(value);
}

export function createChatAppearance(env: AppearanceEnv): ChatAppearanceApi {
  /** Strips everything that could break out of a `font-family` value, then caps the length. */
  function sanitizeFont(value: unknown): string {
    let s = text(value).trim();
    if (!s) return "";
    s = s.replace(/[\u0000-\u001f\u007f]/g, "").replace(/[;{}<>]/g, "").slice(0, appearanceKeys.maxFontLen).trim();
    return s;
  }

  /**
   * Read the stored family, sanitise it, and heal the stored value when it is not the sanitised
   * shape. Empty or illegal-only input means "default sans" and the key is removed, so the
   * generated head guard and the runtime cannot disagree about what the user picked. A storage
   * failure keeps the session usable: the clean value is still applied.
   */
  function readFont(): string {
    let raw = "";
    try {
      raw = env.storage.getItem(appearanceKeys.font) || "";
    } catch (e) {
      return "";
    }
    const clean = sanitizeFont(raw);
    if (clean !== raw) {
      try {
        if (clean) env.storage.setItem(appearanceKeys.font, clean);
        else env.storage.removeItem(appearanceKeys.font);
      } catch (e) {
        // Storage can be blocked; the sanitised value is still applied below.
      }
    }
    return clean;
  }

  function readFx(): string {
    try {
      // 权威白名单：chatTextFxRule().values。APPEARANCE_FX 只负责中文标签，不参与判定，
      // 所以两者不可能再分叉（原来白名单分别写在这里和 settings/page.ts 里）。
      const rule = chatTextFxRule();
      const v = env.storage.getItem(appearanceKeys.fx) || rule.fallback;
      return (rule.values as readonly string[]).indexOf(v) >= 0 ? v : rule.fallback;
    } catch (e) {
      return "off";
    }
  }

  function presetFor(font: unknown): FontPreset | null {
    const s = sanitizeFont(font);
    for (let i = 0; i < APPEARANCE_PRESETS.length; i++) {
      if (APPEARANCE_PRESETS[i].value === s) return APPEARANCE_PRESETS[i];
    }
    return null;
  }

  function root(doc?: AppearanceDoc | null): AppearanceRoot | null {
    const target = doc || env.doc || null;
    return target ? target.documentElement || null : null;
  }

  /** Writes (or clears) `--chat-font-family` on the root element. */
  function applyFont(font: unknown, doc?: AppearanceDoc | null): void {
    const html = root(doc);
    if (!html || !html.style) return;
    const s = sanitizeFont(font);
    if (s) html.style.setProperty("--chat-font-family", s);
    else html.style.removeProperty("--chat-font-family");
  }

  /** Writes (or clears) `data-text-fx`; an unknown effect value means "off". */
  function applyFx(fx: unknown, doc?: AppearanceDoc | null): void {
    const html = root(doc);
    if (!html || !html.setAttribute) return;
    const v = APPEARANCE_FX[text(fx)] ? text(fx) : "off";
    if (v === "off") {
      if (html.removeAttribute) html.removeAttribute("data-text-fx");
    } else {
      html.setAttribute("data-text-fx", v);
    }
  }

  /** @returns the sanitised value that was stored (and applied). */
  function setFont(font: unknown): string {
    const s = sanitizeFont(font);
    try {
      if (s) env.storage.setItem(appearanceKeys.font, s);
      else env.storage.removeItem(appearanceKeys.font);
    } catch (e) {
      // Storage can be blocked; the value is still applied for this session.
    }
    applyFont(s);
    return s;
  }

  function setFx(fx: unknown): string {
    const v = APPEARANCE_FX[text(fx)] ? text(fx) : "off";
    try {
      env.storage.setItem(appearanceKeys.fx, v);
    } catch (e) {
      // Same as setFont.
    }
    applyFx(v);
    return v;
  }

  function applyAll(doc?: AppearanceDoc | null): void {
    applyFont(readFont(), doc);
    applyFx(readFx(), doc);
  }

  return {
    // 这三个也是 getter：createChatAppearance 在**装载时**就被调用（模块顶层那句
    // `createChatAppearance(...)`），那时片段里的 const 还在 TDZ。属性改成 getter 后，
    // 读取发生在外部真正用到 LS_FONT / MAX_FONT_LEN 的时候。
    get LS_FONT() { return appearanceKeys.font; },
    get LS_FX() { return appearanceKeys.fx; },
    FX: APPEARANCE_FX,
    PRESETS: APPEARANCE_PRESETS,
    get MAX_FONT_LEN() { return appearanceKeys.maxFontLen; },
    sanitizeFont: sanitizeFont,
    readFont: readFont,
    readFx: readFx,
    presetFor: presetFor,
    applyFont: applyFont,
    applyFx: applyFx,
    setFont: setFont,
    setFx: setFx,
    applyAll: applyAll,
  };
}
