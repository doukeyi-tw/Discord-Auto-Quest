import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import { DEFAULT_SETTINGS, SETTINGS_STORAGE_KEY } from '../src/shared/settings.ts';
import { createDocument } from './dom.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

class FakeMutationObserver {
  static instances: FakeMutationObserver[] = [];
  readonly callback: MutationCallback;
  observed: { target: Node; options: MutationObserverInit } | null = null;
  disconnected = false;

  constructor(callback: MutationCallback) {
    this.callback = callback;
    FakeMutationObserver.instances.push(this);
  }

  observe(target: Node, options: MutationObserverInit): void {
    this.observed = { target, options };
  }

  disconnect(): void {
    this.disconnected = true;
  }
}

test('the built panel mounts, answers pings and cleans up when leaving quest-home', async () => {
  FakeMutationObserver.instances = [];
  const fake = createDocument();
  (fake as unknown as { cookie: string }).cookie = 'locale=zh-TW';
  const runtimeListeners: Array<
    (message: unknown, sender: unknown, sendResponse: (response?: unknown) => void) => boolean
  > = [];
  const posted: unknown[] = [];
  const consoleMessages: string[] = [];
  const windowListeners = new Map<string, Array<(event: unknown) => void>>();
  const fakeWindow = {
    location: { pathname: '/quest-home', origin: 'https://discord.com' },
    addEventListener(type: string, listener: (event: unknown) => void) {
      const list = windowListeners.get(type) ?? [];
      list.push(listener);
      windowListeners.set(type, list);
    },
    removeEventListener(type: string, listener: (event: unknown) => void) {
      const list = windowListeners.get(type) ?? [];
      windowListeners.set(
        type,
        list.filter((entry) => entry !== listener)
      );
    },
    postMessage(message: unknown) {
      posted.push(message);
    }
  };
  const settings = { ...DEFAULT_SETTINGS, autoStart: false };
  const heldSend: { callback: ((response: { success: boolean }) => void) | null } = {
    callback: null
  };
  let holdSend = false;
  let failInvalidated = false;
  const storedLocale: { value: string | null } = { value: null };
  const chrome = {
    runtime: {
      id: 'test-extension',
      lastError: undefined as { message?: string } | undefined,
      getURL: (path: string) => `chrome-extension://test-extension/${path}`,
      onMessage: {
        addListener: (
          listener: (
            message: unknown,
            sender: unknown,
            sendResponse: (response?: unknown) => void
          ) => boolean
        ) => {
          runtimeListeners.push(listener);
        }
      },
      sendMessage: (
        _message: unknown,
        callback: (response: { success: boolean }) => void
      ) => {
        if (failInvalidated) {
          chrome.runtime.lastError = { message: 'Extension context invalidated.' };
          callback({ success: false });
          chrome.runtime.lastError = undefined;
          return;
        }
        if (holdSend) {
          heldSend.callback = callback;
          return;
        }
        callback({ success: true });
      }
    },
    storage: {
      local: {
        get: (
          key: string | string[],
          callback: (items: Record<string, unknown>) => void
        ) => {
          if (Array.isArray(key)) {
            const items: Record<string, unknown> = {};
            for (const name of key) {
              if (name === SETTINGS_STORAGE_KEY) items[name] = settings;
              if (name === 'uiLocale.v1') items[name] = storedLocale.value;
            }
            callback(items);
            return;
          }
          callback(key === SETTINGS_STORAGE_KEY ? { [key]: settings } : {});
        },
        set: (items: Record<string, unknown>, callback?: () => void) => {
          if ('uiLocale.v1' in items) storedLocale.value = String(items['uiLocale.v1']);
          callback?.();
        }
      }
    }
  };
  const bundle = readFileSync(join(root, 'dist', 'content', 'quest-home.js'), 'utf8');
  const context = vm.createContext({
    window: fakeWindow,
    document: fake.document,
    chrome,
    console: {
      info: (...args: unknown[]) => consoleMessages.push(args.map(String).join(' ')),
      warn: (...args: unknown[]) => consoleMessages.push(args.map(String).join(' ')),
      error: (...args: unknown[]) => consoleMessages.push(args.map(String).join(' '))
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    NodeFilter: { SHOW_TEXT: 4 },
    CSS: { escape: (value: string) => value },
    MutationObserver: FakeMutationObserver,
    navigator: { language: 'zh-TW', languages: ['zh-TW'] },
    URL
  });

  vm.runInContext(bundle, context, { filename: 'content/quest-home.js' });

  const host = fake.getElementById('discord-auto-quest-root');
  assert.ok(host);
  assert.ok(host.shadowRoot);
  assert.ok(host.shadowRoot.querySelector('.panel'));
  assert.ok(host.shadowRoot.querySelector('.launcher'));
  assert.equal(host.shadowRoot.querySelector('.eyebrow')?.textContent, 'Boring Team');
  assert.equal(host.shadowRoot.querySelector('.name')?.textContent, 'Discord Auto Quest');
  assert.equal(host.shadowRoot.querySelector('.credit')?.textContent, '製作者 doukeyi_tw');
  assert.equal(host.shadowRoot.querySelector('.reset')?.textContent, '重製');
  assert.equal(storedLocale.value, 'zh_TW');
  assert.equal(runtimeListeners.length, 1);
  assert.equal(FakeMutationObserver.instances.length, 1);
  assert.equal(FakeMutationObserver.instances[0]?.observed?.options.childList, true);

  let pingResponse: unknown = null;
  runtimeListeners[0]?.({ type: 'PANEL_PING' }, { id: 'test-extension' }, (response) => {
    pingResponse = response;
  });
  assert.equal((pingResponse as { ok?: boolean }).ok, true);

  fakeWindow.location.pathname = '/channels/@me';
  runtimeListeners[0]?.(
    { type: 'ROUTE_CHANGED', onQuestPage: false },
    { id: 'test-extension' },
    () => {}
  );
  assert.equal(fake.getElementById('discord-auto-quest-root'), null);
  assert.equal(FakeMutationObserver.instances[0]?.disconnected, true);

  fakeWindow.location.pathname = '/quest-home';
  runtimeListeners[0]?.(
    { type: 'ROUTE_CHANGED', onQuestPage: true },
    { id: 'test-extension' },
    () => {}
  );
  assert.ok(fake.getElementById('discord-auto-quest-root'));
  assert.equal(FakeMutationObserver.instances.length, 2);
  assert.equal(FakeMutationObserver.instances[1]?.observed?.options.childList, true);
  assert.equal(posted.length, 0);

  const remounted = fake.getElementById('discord-auto-quest-root');
  assert.ok(remounted?.shadowRoot);
  const action = remounted.shadowRoot.querySelector('.action');
  assert.ok(action);
  holdSend = true;
  action.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.ok(heldSend.callback);
  fakeWindow.location.pathname = '/channels/@me';
  runtimeListeners[0]?.(
    { type: 'ROUTE_CHANGED', onQuestPage: false },
    { id: 'test-extension' },
    () => {}
  );
  heldSend.callback?.({ success: true });
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    posted.some(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'QUEST_START'
    ),
    false
  );
  assert.equal(
    posted.some(
      (message) =>
        typeof message === 'object' &&
        message !== null &&
        'type' in message &&
        message.type === 'QUEST_CANCEL'
    ),
    true
  );
  fakeWindow.location.pathname = '/quest-home';
  runtimeListeners[0]?.(
    { type: 'ROUTE_CHANGED', onQuestPage: true },
    { id: 'test-extension' },
    () => {}
  );
  const finalHost = fake.getElementById('discord-auto-quest-root');
  assert.ok(finalHost?.shadowRoot);
  assert.equal(finalHost.shadowRoot.querySelector('.action')?.textContent, '開始執行任務');
  assert.equal(finalHost.shadowRoot.querySelector('.state-chip')?.textContent, '待命');
  (fake as unknown as { cookie: string }).cookie = 'locale=en-US';
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const englishHost = fake.getElementById('discord-auto-quest-root');
  assert.ok(englishHost?.shadowRoot);
  assert.equal(englishHost.shadowRoot.querySelector('.name')?.textContent, 'Discord Auto Quest');
  assert.equal(englishHost.shadowRoot.querySelector('.eyebrow')?.textContent, 'Boring Team');
  assert.equal(englishHost.shadowRoot.querySelector('.action')?.textContent, 'Start quests');
  assert.equal(englishHost.shadowRoot.querySelector('.reset')?.textContent, 'Reset');
  assert.equal(englishHost.shadowRoot.querySelector('.state-chip')?.textContent, 'Idle');
  assert.equal(storedLocale.value, 'en');
  (fake as unknown as { cookie: string }).cookie = 'locale=zh-CN';
  await new Promise((resolve) => setTimeout(resolve, 1100));
  const chineseHost = fake.getElementById('discord-auto-quest-root');
  assert.ok(chineseHost?.shadowRoot);
  assert.equal(chineseHost.shadowRoot.querySelector('.action')?.textContent, '开始执行任务');
  assert.equal(chineseHost.shadowRoot.querySelector('.eyebrow')?.textContent, 'Boring Team');
  assert.equal(chineseHost.shadowRoot.querySelector('.reset')?.textContent, '重制');
  assert.equal(storedLocale.value, 'zh_CN');
  failInvalidated = true;
  for (const listener of windowListeners.get('message') ?? []) {
    listener({
      source: fakeWindow,
      data: {
        prefix: 'DISCORD_AUTO_QUEST',
        type: 'QUEST_IDLE',
        data: { nextScanAt: 0, failures: 0, ran: 0 }
      }
    });
  }
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(
    consoleMessages.some((line) => line.includes('Could not report status')),
    false
  );
  assert.equal(
    consoleMessages.some((line) => line.includes('Extension context invalidated')),
    false
  );
  const leaked = Object.keys(fakeWindow).filter((key) => /quest|boring|^__/i.test(key));
  assert.deepEqual(leaked, []);
});
