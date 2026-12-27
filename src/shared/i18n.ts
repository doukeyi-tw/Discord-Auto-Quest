import en from '../../_locales/en/messages.json' with { type: 'json' };
import zhTW from '../../_locales/zh_TW/messages.json' with { type: 'json' };
import zhCN from '../../_locales/zh_CN/messages.json' with { type: 'json' };

interface LocaleEntry {
  message: string;
}

type LocaleCatalog = Record<string, LocaleEntry>;

export type UiLocale = 'en' | 'zh_TW' | 'zh_CN';
export type MessageKey = keyof typeof en;

export const UI_LOCALE_STORAGE_KEY = 'uiLocale.v1';

const CATALOGS: Record<UiLocale, LocaleCatalog> = {
  en: en as LocaleCatalog,
  zh_TW: zhTW as LocaleCatalog,
  zh_CN: zhCN as LocaleCatalog
};

const UI_LOCALES: readonly UiLocale[] = ['en', 'zh_TW', 'zh_CN'];

export function isUiLocale(value: unknown): value is UiLocale {
  return typeof value === 'string' && UI_LOCALES.includes(value as UiLocale);
}

export function resolveLocale(raw: string | null | undefined): UiLocale {
  const normalized = String(raw ?? '')
    .trim()
    .replace(/_/g, '-')
    .toLowerCase();
  if (!normalized) return 'en';
  if (normalized !== 'zh' && !normalized.startsWith('zh-')) return 'en';
  if (normalized.includes('hans')) return 'zh_CN';
  if (normalized.includes('hant')) return 'zh_TW';
  if (/(^|-)tw($|-)|(^|-)hk($|-)|(^|-)mo($|-)/.test(normalized)) return 'zh_TW';
  if (/(^|-)cn($|-)|(^|-)sg($|-)|(^|-)my($|-)/.test(normalized)) return 'zh_CN';
  return 'zh_TW';
}

export function readCookie(name: string, cookieHeader: string): string | null {
  for (const part of cookieHeader.split(';')) {
    const trimmed = part.trim();
    if (!trimmed) continue;
    const separator = trimmed.indexOf('=');
    if (separator < 0) continue;
    if (trimmed.slice(0, separator).trim() !== name) continue;
    const raw = trimmed.slice(separator + 1).trim();
    try {
      return decodeURIComponent(raw);
    } catch {
      return raw;
    }
  }
  return null;
}

export function detectDocumentLocale(): UiLocale {
  if (typeof document === 'undefined') return 'zh_TW';
  const cookie = typeof document.cookie === 'string' ? document.cookie : '';
  const cookieLocale = readCookie('locale', cookie);
  if (cookieLocale) return resolveLocale(cookieLocale);
  const html = document.documentElement;
  const htmlLang = html?.lang || html?.getAttribute?.('lang') || '';
  if (htmlLang.trim()) return resolveLocale(htmlLang);
  if (typeof navigator !== 'undefined') {
    const nav = navigator.language || (Array.isArray(navigator.languages) ? navigator.languages[0] : '');
    if (nav) return resolveLocale(nav);
  }
  return 'en';
}

function fillCount(text: string, substitutions?: string | string[]): string {
  if (substitutions === undefined) return text;
  const value = Array.isArray(substitutions) ? substitutions[0] : substitutions;
  if (value === undefined) return text;
  return text.replace('$COUNT$', value);
}

export function translate(
  locale: UiLocale,
  key: MessageKey,
  substitutions?: string | string[]
): string {
  const text =
    CATALOGS[locale][key]?.message ??
    CATALOGS.en[key]?.message ??
    String(key);
  return fillCount(text, substitutions);
}
