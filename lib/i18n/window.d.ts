/**
 * The two data globals the lazy dictionary script publishes (`/shared/core/i18n-dict.js`). They are
 * read once by the dictionary loader in deps.ts; nothing else in the slice names them.
 * @module lib/i18n/window
 */

declare global {
  interface Window {
    /** The flat `zh -> en` dictionary object written by the data file. */
    i18nDict?: unknown;
    /** The `[pattern, replacement]` rule list written by the same file. */
    i18nPatterns?: unknown;
  }
}

export {};
