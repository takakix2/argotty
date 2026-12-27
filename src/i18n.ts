import en from './locales/en.json';
import ja from './locales/ja.json';

type LocaleDict = Record<string, string>;

export type LanguageCode = 'auto' | 'en' | 'ja';

const VALID_LANGS = new Set<string>(['en', 'ja']);

export class I18nManager {
  private currentLang: 'en' | 'ja' = 'en';
  private dict: LocaleDict = en;

  constructor() {
    this.init();
  }

  /**
   * Initializes language from localStorage or navigator
   */
  public init() {
    const stored = localStorage.getItem('app-language');
    // Validate stored value; fall back to auto-detection for unknown values
    const lang = stored && VALID_LANGS.has(stored) ? stored as 'en' | 'ja'
      : (navigator.language.startsWith('ja') ? 'ja' : 'en');
    this.setLanguage(stored === 'auto' ? 'auto' : lang);
  }

  /**
   * Changes the language and translates the DOM
   */
  public setLanguage(lang: 'en' | 'ja' | 'auto') {
    if (lang === 'auto') {
      localStorage.setItem('app-language', 'auto');
      this.currentLang = navigator.language.startsWith('ja') ? 'ja' : 'en';
    } else {
      localStorage.setItem('app-language', lang);
      this.currentLang = lang;
    }

    this.dict = this.currentLang === 'ja' ? ja : en;
    this.applyTranslations(document);
  }

  /** The language in use (after resolving `auto`). Used for the language of emails Firebase sends
   *  (`syncAuth.ts`). */
  public getActiveLanguage(): 'en' | 'ja' {
    return this.currentLang;
  }

  public getLanguage(): LanguageCode {
    return (localStorage.getItem('app-language') as LanguageCode) || 'auto';
  }

  /**
   * Translates a specific key
   */
  public t(key: string, args?: Record<string, string>): string {
    let str = this.dict[key];
    if (!str) {
      // Fallback to English if key missing in Japanese
      str = en[key as keyof typeof en] || key;
    }

    if (args) {
      for (const [k, v] of Object.entries(args)) {
        str = str.replaceAll(`{${k}}`, v);
      }
    }
    return str;
  }

  /**
   * Translates all elements with data-i18n / data-i18n-html attributes.
   *
   * - data-i18n      → textContent (safe, no HTML injection)
   * - data-i18n-html → innerHTML  (for strings containing <br>, <code>, etc.)
   */
  public applyTranslations(root: HTMLElement | Document) {
    // Safe path: textContent (select options, labels, buttons, etc.)
    // If `data-i18n-args` (JSON) is present, interpolate it; such sentences are re-translated when the
    // language changes.
    root.querySelectorAll('[data-i18n]').forEach((el) => {
      const key = el.getAttribute('data-i18n');
      if (key) el.textContent = this.t(key, i18nArgs(el));
    });

    // HTML path: innerHTML (hint paragraphs with <br>/<code> tags)
    root.querySelectorAll('[data-i18n-html]').forEach((el) => {
      const key = el.getAttribute('data-i18n-html');
      if (key) el.innerHTML = this.t(key);
    });

    // aria-label (buttons without text, such as the "?" in settings headings)
    root.querySelectorAll('[data-i18n-aria-label]').forEach((el) => {
      const key = el.getAttribute('data-i18n-aria-label');
      if (key) el.setAttribute('aria-label', this.t(key));
    });

    // title (hover description for buttons without text)
    root.querySelectorAll('[data-i18n-title]').forEach((el) => {
      const key = el.getAttribute('data-i18n-title');
      if (key) el.setAttribute('title', this.t(key));
    });
  }
}

/** Interpolation values from `data-i18n-args` (a JSON map of strings). Missing, unreadable or non-string
 *  values are ignored. */
function i18nArgs(el: Element): Record<string, string> | undefined {
  const raw = el.getAttribute('data-i18n-args');
  if (!raw) return undefined;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== 'object' || parsed === null) return undefined;
    return Object.fromEntries(Object.entries(parsed).filter((e): e is [string, string] => typeof e[1] === 'string'));
  } catch {
    return undefined;
  }
}

// Global instance
export const i18n = new I18nManager();
