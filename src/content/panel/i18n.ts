import {
  UI_LOCALE_STORAGE_KEY,
  detectDocumentLocale,
  translate,
  type MessageKey,
  type UiLocale
} from '../../shared/i18n.ts';

export type { MessageKey };

let publishedLocale: UiLocale | null = null;

export function currentLocale(): UiLocale {
  return detectDocumentLocale();
}

export function publishLocale(locale: UiLocale): void {
  if (publishedLocale === locale) return;
  publishedLocale = locale;
  if (typeof chrome === 'undefined' || !chrome.storage?.local?.set) return;
  try {
    chrome.storage.local.set({ [UI_LOCALE_STORAGE_KEY]: locale }, () => {
      const error = chrome.runtime?.lastError;
      if (error) console.warn('[Discord Auto Quest] Could not persist UI locale:', error.message);
    });
  } catch (error) {
    console.warn('[Discord Auto Quest] Could not persist UI locale:', error);
  }
}

export function t(key: MessageKey, substitutions?: string | string[]): string {
  return translate(currentLocale(), key, substitutions);
}
