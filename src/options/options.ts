import {
  UI_LOCALE_STORAGE_KEY,
  isUiLocale,
  resolveLocale,
  translate,
  type MessageKey,
  type UiLocale
} from '../shared/i18n.ts';
import {
  SETTINGS_STORAGE_KEY,
  normalizeSettings,
  type LogLevel,
  type Settings
} from '../shared/settings.ts';

function element<T extends HTMLElement>(id: string): T {
  const node = document.getElementById(id);
  if (!node) throw new Error(`Missing options element #${id}`);
  return node as T;
}

const form = element<HTMLFormElement>('settings-form');
const autoStartInput = element<HTMLInputElement>('autoStart');
const autoEnrollInput = element<HTMLInputElement>('autoEnroll');
const autoRescanInput = element<HTMLInputElement>('autoRescan');
const videoProbeInput = element<HTMLInputElement>('videoProbe');
const concurrencyInput = element<HTMLInputElement>('concurrency');
const videoStepMsInput = element<HTMLInputElement>('videoStepMs');
const logLevelSelect = element<HTMLSelectElement>('logLevel');
const saveStatus = element<HTMLParagraphElement>('save-status');
const translatedNodes = document.querySelectorAll<HTMLElement>('[data-i18n]');

let uiLocale: UiLocale = 'zh_TW';

function tr(key: MessageKey, error?: string): string {
  const text = translate(uiLocale, key);
  return error === undefined ? text : text.replace('{error}', error);
}

function applyTranslations(locale: UiLocale): void {
  uiLocale = locale;
  document.documentElement.lang = locale.replace('_', '-');
  document.title = tr('optionsTitle');
  for (const node of translatedNodes) {
    const key = node.dataset.i18n;
    if (!key) continue;
    node.textContent = tr(key as MessageKey);
  }
  if (saveStatus.dataset.state === 'ok') saveStatus.textContent = tr('optionsSaved');
  if (saveStatus.dataset.state === 'error' && saveStatus.dataset.errorKey) {
    saveStatus.textContent = tr(
      saveStatus.dataset.errorKey as MessageKey,
      saveStatus.dataset.errorDetail ?? ''
    );
  }
}

function browserLocale(): UiLocale {
  try {
    return resolveLocale(chrome.i18n?.getUILanguage?.() ?? '');
  } catch {
    return 'zh_TW';
  }
}

function showStatusKey(key: MessageKey, detail: string | undefined, state: 'ok' | 'error'): void {
  saveStatus.textContent = tr(key, detail);
  saveStatus.dataset.state = state;
  if (detail === undefined) {
    delete saveStatus.dataset.errorKey;
    delete saveStatus.dataset.errorDetail;
  } else {
    saveStatus.dataset.errorKey = key;
    saveStatus.dataset.errorDetail = detail;
  }
}

function writeForm(settings: Settings): void {
  autoStartInput.checked = settings.autoStart;
  autoEnrollInput.checked = settings.autoEnroll;
  autoRescanInput.checked = settings.autoRescan;
  videoProbeInput.checked = settings.videoProbe;
  concurrencyInput.value = String(settings.concurrency);
  videoStepMsInput.value = String(settings.videoStepMs);
  logLevelSelect.value = settings.logLevel;
}

function readForm(): Settings {
  return normalizeSettings({
    autoStart: autoStartInput.checked,
    autoEnroll: autoEnrollInput.checked,
    autoRescan: autoRescanInput.checked,
    videoProbe: videoProbeInput.checked,
    concurrency: Number(concurrencyInput.value),
    videoStepMs: Number(videoStepMsInput.value),
    logLevel: logLevelSelect.value as LogLevel
  });
}

function load(): void {
  try {
    chrome.storage.local.get(
      [SETTINGS_STORAGE_KEY, UI_LOCALE_STORAGE_KEY],
      (items) => {
        const stored = items as Record<string, unknown>;
        const storedLocale = stored[UI_LOCALE_STORAGE_KEY];
        applyTranslations(isUiLocale(storedLocale) ? storedLocale : browserLocale());
        const error = chrome.runtime.lastError;
        if (error) {
          showStatusKey('optionsLoadFailed', error.message ?? tr('optionsUnknownError'), 'error');
          writeForm(normalizeSettings(undefined));
          return;
        }
        writeForm(normalizeSettings(stored[SETTINGS_STORAGE_KEY]));
      }
    );
  } catch (error) {
    applyTranslations(browserLocale());
    showStatusKey(
      'optionsLoadFailed',
      error instanceof Error ? error.message : String(error),
      'error'
    );
    writeForm(normalizeSettings(undefined));
  }
}

form.addEventListener('submit', (event) => {
  event.preventDefault();
  if (!form.reportValidity()) return;

  const settings = readForm();
  try {
    chrome.storage.local.set({ [SETTINGS_STORAGE_KEY]: settings }, () => {
      const error = chrome.runtime.lastError;
      if (error) {
        showStatusKey('optionsSaveFailed', error.message ?? tr('optionsUnknownError'), 'error');
        return;
      }
      writeForm(settings);
      showStatusKey('optionsSaved', undefined, 'ok');
    });
  } catch (error) {
    showStatusKey(
      'optionsSaveFailed',
      error instanceof Error ? error.message : String(error),
      'error'
    );
  }
});

if (typeof chrome.storage.onChanged?.addListener === 'function') {
  chrome.storage.onChanged.addListener((changes, areaName) => {
    if (areaName !== 'local') return;
    const change = changes[UI_LOCALE_STORAGE_KEY];
    if (change && isUiLocale(change.newValue)) {
      applyTranslations(change.newValue);
    }
  });
}

load();
