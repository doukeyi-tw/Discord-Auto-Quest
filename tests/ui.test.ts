import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import vm from 'node:vm';
import {
  claimButtonIn,
  claimStarts,
  isClaimConfirmed,
  pressClaimButton,
  waitForClaimConfirmation,
  type ClaimContext
} from '../src/content/panel/claim.ts';
import { formatEta, normalizeQuestName, skipReasonText } from '../src/content/panel/format.ts';
import { t } from '../src/content/panel/i18n.ts';
import { readCookie, resolveLocale } from '../src/shared/i18n.ts';
import {
  buildQuestRow,
  questDone,
  questPriority,
  rowStateOf,
  sortQuestRows
} from '../src/content/panel/rows.ts';
import { BodyChildObserver } from '../src/content/observer.ts';
import type { QuestRow } from '../src/shared/protocol.ts';
import { buildCard, createDocument } from './dom.ts';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');

function row(overrides: Partial<QuestRow> = {}): QuestRow {
  return {
    id: 'q1',
    name: 'Quest',
    progress: 0,
    target: 100,
    completed: false,
    failed: false,
    ineligible: false,
    claimed: false,
    eta: null,
    ...overrides
  };
}

test('the locale catalogs stay aligned on every key', () => {
  const catalogs = new Map<string, Record<string, unknown>>();
  for (const locale of ['en', 'zh_TW', 'zh_CN']) {
    const path = join(root, '_locales', locale, 'messages.json');
    catalogs.set(locale, JSON.parse(readFileSync(path, 'utf8')) as Record<string, unknown>);
  }
  const base = Object.keys(catalogs.get('zh_TW') ?? {}).sort();
  assert.ok(base.length > 20);
  assert.ok(base.includes('statusSuspended'));
  assert.ok(base.includes('reasonEnrollmentBlocked'));
  for (const [locale, catalog] of catalogs) {
    assert.deepEqual(Object.keys(catalog).sort(), base, `${locale} keys drifted`);
  }
});

test('the panel lets clicks pass through its closed area and keeps manual claim green', () => {
  const css = readFileSync(join(root, 'src', 'content', 'panel', 'panel.css'), 'utf8');
  assert.match(css, /:host\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.root\s*\{[^}]*pointer-events:\s*none/s);
  assert.match(css, /\.panel\.is-open\s*\{[^}]*pointer-events:\s*auto/s);
  assert.match(css, /\.launcher\s*\{[^}]*pointer-events:\s*auto/s);
  assert.match(css, /\.claim\s*\{[^}]*background:\s*var\(--ok\)/s);
  assert.equal(css.includes('.claim.is-manual'), false);
});

test('quest rows sort by claimable, running, claimed, then unsupported', () => {
  const rows = [
    row({ id: 'claimed', completed: true, claimed: true }),
    row({ id: 'unsupported', skipped: true, reason: 'unsupported:PLAY_ON_XBOX' }),
    row({ id: 'running', progress: 10 }),
    row({ id: 'claimable', completed: true }),
    row({ id: 'blocked', ineligible: true, reason: 'enrollmentBlocked' })
  ];
  assert.deepEqual(
    sortQuestRows(rows).map((quest) => quest.id),
    ['claimable', 'running', 'claimed', 'unsupported', 'blocked']
  );
  assert.equal(questPriority(row({ completed: true })), 0);
  assert.equal(questPriority(row({ progress: 10 })), 1);
  assert.equal(questPriority(row({ completed: true, claimed: true })), 2);
  assert.equal(questPriority(row({ skipped: true })), 3);
});

test('the panel follows the Discord locale instead of the browser UI language', () => {
  const previousChrome = (globalThis as { chrome?: unknown }).chrome;
  const previousDocument = (globalThis as { document?: unknown }).document;
  (globalThis as { chrome?: unknown }).chrome = {
    i18n: {
      getUILanguage: () => 'en-US',
      getMessage: () => 'browser language must not win'
    }
  };
  const setDiscordLang = (lang: string) => {
    (globalThis as { document?: unknown }).document = {
      cookie: '',
      documentElement: { lang }
    };
  };

  try {
    setDiscordLang('zh-TW');
    assert.equal(t('progressClaimManual'), '立即領取');
    assert.equal(t('actionStart'), '開始執行任務');
    assert.equal(t('statusQuestsFailed', ['3']), '3 個任務失敗');
    assert.equal(t('statusSuspended'), '任務存取已暫停');

    setDiscordLang('zh-CN');
    assert.equal(t('progressClaimManual'), '立即领取');
    assert.equal(t('actionStart'), '开始执行任务');

    setDiscordLang('en-US');
    assert.equal(t('progressClaimManual'), 'Claim now');
    assert.equal(t('actionStart'), 'Start quests');
    assert.equal(t('statusQuestsFailed', ['3']), '3 quest(s) failed');

    setDiscordLang('ja');
    assert.equal(t('progressClaimManual'), 'Claim now');

    (globalThis as { document?: unknown }).document = {
      cookie: 'foo=bar; locale=zh-CN',
      documentElement: { lang: 'en-US' }
    };
    assert.equal(t('progressClaimManual'), '立即领取');

    (globalThis as { document?: unknown }).document = {
      cookie: 'locale=en-US',
      documentElement: { lang: 'zh-TW' }
    };
    assert.equal(t('progressClaimManual'), 'Claim now');
  } finally {
    if (previousChrome === undefined) delete (globalThis as { chrome?: unknown }).chrome;
    else (globalThis as { chrome?: unknown }).chrome = previousChrome;
    if (previousDocument === undefined) delete (globalThis as { document?: unknown }).document;
    else (globalThis as { document?: unknown }).document = previousDocument;
  }
});

test('locale resolution maps Discord language tags to shipped catalogs', () => {
  assert.equal(resolveLocale('zh-TW'), 'zh_TW');
  assert.equal(resolveLocale('zh-Hant'), 'zh_TW');
  assert.equal(resolveLocale('zh-HK'), 'zh_TW');
  assert.equal(resolveLocale('zh-CN'), 'zh_CN');
  assert.equal(resolveLocale('zh-Hans'), 'zh_CN');
  assert.equal(resolveLocale('zh-SG'), 'zh_CN');
  assert.equal(resolveLocale('en-US'), 'en');
  assert.equal(resolveLocale('ja'), 'en');
  assert.equal(resolveLocale(''), 'en');
  assert.equal(readCookie('locale', 'a=1; locale=zh-TW; b=2'), 'zh-TW');
  assert.equal(readCookie('locale', 'xlocale=zh-TW'), null);
});

test('every shipped locale keeps the product name, Boring Team eyebrow, and reset labels', () => {
  const expected = [
    { locale: 'en', reset: 'Reset', noResponse: 'Engine not responding; use Reset' },
    { locale: 'zh_TW', reset: '重製', noResponse: '引擎沒有回應，請按重製' },
    { locale: 'zh_CN', reset: '重制', noResponse: '引擎没有响应，请按重制' }
  ] as const;
  for (const { locale, reset, noResponse } of expected) {
    const catalog = JSON.parse(
      readFileSync(join(root, '_locales', locale, 'messages.json'), 'utf8')
    ) as Record<string, { message: string }>;
    assert.equal(catalog.appName?.message, 'Discord Auto Quest');
    assert.equal(catalog.panelEyebrow?.message, 'Boring Team');
    assert.equal(catalog.actionForceReset?.message, reset);
    assert.equal(catalog.statusNoResponse?.message, noResponse);
  }
});

test('the claim button lookup skips disabled buttons and reports them', () => {
  const enabled = {
    disabled: false,
    textContent: '領取獎勵',
    getAttribute: () => null
  };
  const disabled = {
    disabled: true,
    textContent: '領取獎勵',
    getAttribute: () => null
  };
  const other = {
    disabled: false,
    textContent: '立即暢玩',
    getAttribute: () => null
  };
  const find = (buttons: unknown[]) =>
    claimButtonIn({ querySelectorAll: () => buttons } as unknown as Element);

  assert.equal(find([other, disabled, enabled]).button, enabled as unknown as HTMLElement);
  const blocked = find([other, disabled]);
  assert.equal(blocked.button, null);
  assert.equal(blocked.disabled, true);
  const empty = find([other]);
  assert.equal(empty.button, null);
  assert.equal(empty.disabled, false);
});

test('the card lookup starts from the quest id before the display name', () => {
  const node = { id: 'by-id' };
  const fakeDocument = {
    querySelector: (selector: string) => (selector.includes('quest-1') ? node : null),
    createTreeWalker: () => ({ nextNode: () => null }),
    body: null
  };
  const context: ClaimContext = {
    document: fakeDocument as unknown as Document,
    host: null,
    highlight: () => {}
  };
  const starts = claimStarts({ id: 'quest-1', name: 'Whatever' }, context);
  assert.equal(starts[0], node as unknown as Element);
});

test('end to end: a click on the panel button presses the right card', () => {
  const fake = createDocument();
  const target = buildCard({
    id: 'quest-42',
    name: 'Exterminatus Trailer',
    buttons: [{ label: '立即加入願望清單' }, { label: '領取獎勵' }]
  });
  const decoy = buildCard({
    id: 'quest-99',
    name: 'Exterminatus Trailer Deluxe',
    buttons: [{ label: '領取獎勵' }]
  });
  fake.body.appendChild(target);
  fake.body.appendChild(decoy);

  const clicked: string[] = [];
  for (const card of [target, decoy]) {
    for (const button of card.querySelectorAll('button')) {
      button.addEventListener('click', () => clicked.push(button.textContent));
    }
  }
  const highlights: unknown[] = [];
  const result = pressClaimButton(
    { id: 'quest-42', name: 'Exterminatus Trailer' },
    {
      document: fake.document,
      host: null,
      highlight: (card) => highlights.push(card)
    }
  );

  assert.deepEqual(result, { ok: true });
  assert.deepEqual(clicked, ['領取獎勵']);
  assert.equal(highlights.length, 1);
});

test('end to end: a card without an id is still found by its name', () => {
  const fake = createDocument();
  const card = buildCard({
    name: 'Star Valley Beta',
    buttons: [{ label: '領取獎勵' }]
  });
  fake.body.appendChild(card);
  let pressed = 0;
  card.querySelectorAll('button')[0]?.addEventListener('click', () => {
    pressed += 1;
  });

  const result = pressClaimButton(
    { id: 'unknown-id', name: 'Star Valley Beta' },
    { document: fake.document, host: null, highlight: () => {} }
  );
  assert.deepEqual(result, { ok: true });
  assert.equal(pressed, 1);
});

test('end to end: a disabled claim button is reported, not clicked', () => {
  const fake = createDocument();
  const card = buildCard({
    id: 'quest-7',
    name: 'Dune Part Three',
    buttons: [{ label: '領取獎勵', disabled: true }]
  });
  fake.body.appendChild(card);
  let pressed = 0;
  card.querySelectorAll('button')[0]?.addEventListener('click', () => {
    pressed += 1;
  });

  const result = pressClaimButton(
    { id: 'quest-7', name: 'Dune Part Three' },
    { document: fake.document, host: null, highlight: () => {} }
  );
  assert.deepEqual(result, { ok: false, reason: 'disabled' });
  assert.equal(pressed, 0);
});

test('end to end: a card menu button does not shadow the claim button', () => {
  const fake = createDocument();
  const card = fake.createElement('div');
  const header = fake.createElement('div');
  const title = fake.createElement('div');
  title.appendChild(fake.createTextNode('「Menu Quest」任務'));
  const menu = fake.createElement('button');
  menu.textContent = '⋯';
  header.append(title, menu);

  const footer = fake.createElement('div');
  const claim = fake.createElement('button');
  claim.textContent = '領取獎勵';
  footer.appendChild(claim);

  card.append(header, footer);
  fake.body.appendChild(card);
  const clicked: string[] = [];
  menu.addEventListener('click', () => clicked.push('menu'));
  claim.addEventListener('click', () => clicked.push('claim'));

  const result = pressClaimButton(
    { id: 'missing', name: 'Menu Quest' },
    { document: fake.document, host: null, highlight: () => {} }
  );
  assert.deepEqual(result, { ok: true });
  assert.deepEqual(clicked, ['claim']);
});

test('every quest row resolves to exactly one state', () => {
  assert.deepEqual(rowStateOf(row({ skipped: true, reason: 'unsupported:WATCH_VIDEO' })), {
    kind: 'skipped',
    unsupported: true
  });
  assert.deepEqual(rowStateOf(row({ skipped: true, reason: 'tooLong' })), {
    kind: 'skipped',
    unsupported: false
  });
  assert.deepEqual(rowStateOf(row({ ineligible: true, regionLocked: true })), {
    kind: 'ineligible',
    regionLocked: true
  });
  assert.equal(rowStateOf(row({ enrolling: true })).kind, 'enrolling');
  assert.equal(rowStateOf(row({ failed: true })).kind, 'failed');
  assert.equal(rowStateOf(row({ claimed: true, completed: true })).kind, 'claimed');
  assert.equal(rowStateOf(row({ completed: true })).kind, 'claimable');
  assert.equal(rowStateOf(row({ progress: 10 })).kind, 'progress');
  assert.equal(questDone(row({ claimed: true })), true);
  assert.equal(questDone(row({ completed: true })), true);
  assert.equal(questDone(row({})), false);
});

test('rows render progress, claim buttons and skip reasons in the shadow DOM style', () => {
  const fake = createDocument();
  const context = {
    document: fake.document,
    t,
    claim: { document: fake.document, host: null, highlight: () => {} },
    scheduleTimeout: () => {}
  };
  const progressRow = buildQuestRow(row({ progress: 25, target: 100, eta: 90 }), context);
  assert.equal(progressRow.className, 'quest');
  assert.equal(progressRow.dataset.questId, 'q1');
  assert.equal(progressRow.querySelector('.state')?.textContent, '25/100 · 1:30');
  const fill = progressRow.querySelector('.rail')?.querySelector('i') as unknown as
    | HTMLElement
    | null;
  assert.equal(fill?.style.width, '25%');

  const claimRow = buildQuestRow(row({ completed: true }), context);
  const button = claimRow.querySelector('button');
  assert.equal(button?.textContent, '立即領取');
  assert.equal(button?.className, 'claim is-manual');
  assert.equal(claimRow.title, '會按下這張任務卡上的領取按鈕。');

  const skippedRow = buildQuestRow(
    row({ skipped: true, reason: 'unsupported:PLAY_ON_XBOX' }),
    context
  );
  assert.equal(skippedRow.querySelector('.state')?.textContent, '不支援');
  assert.match(skippedRow.title, /PLAY_ON_XBOX/);

  const blockedRow = buildQuestRow(
    row({ ineligible: true, reason: 'enrollmentBlocked' }),
    context
  );
  assert.equal(blockedRow.querySelector('.state')?.textContent, '接取功能暫時封鎖');
  assert.equal(blockedRow.title, '接取功能暫時封鎖');
});

test('pressing the manual claim button reports the quest as claimed', () => {
  const fake = createDocument();
  const card = buildCard({
    id: 'quest-1',
    name: 'Quest',
    buttons: [{ label: '領取獎勵' }]
  });
  const cardButton = card.querySelector('button');
  cardButton?.addEventListener('click', () => {
    if (cardButton) cardButton.textContent = '查看獎勵';
    card.appendChild(fake.createTextNode('已於 2026/12/25 領取此獎勵'));
  });
  fake.body.appendChild(card);
  const claimed: QuestRow[] = [];
  const quest = row({ id: 'quest-1', completed: true });
  const context = {
    document: fake.document,
    t,
    claim: { document: fake.document, host: null, highlight: () => {} },
    scheduleTimeout: () => {},
    onClaimed: (next: QuestRow) => claimed.push(next)
  };
  const questRow = buildQuestRow(quest, context);
  questRow.querySelector('button')?.click();
  return new Promise<void>((resolve, reject) => {
    setTimeout(() => {
      try {
        assert.equal(claimed.length, 1);
        assert.equal(claimed[0], quest);
        resolve();
      } catch (error) {
        reject(error);
      }
    }, 350);
  });
});

test('pressing claim on an already claimed card marks it claimed instead of flashing no button', () => {
  const fake = createDocument();
  const card = buildCard({
    id: 'quest-2',
    name: 'FFXIV',
    buttons: [{ label: '查看獎勵' }]
  });
  card.appendChild(fake.createTextNode('已於 2026/12/26 領取此獎勵'));
  fake.body.appendChild(card);
  const claimed: QuestRow[] = [];
  const quest = row({ id: 'quest-2', name: 'FFXIV', completed: true });
  const questRow = buildQuestRow(quest, {
    document: fake.document,
    t,
    claim: { document: fake.document, host: null, highlight: () => {} },
    scheduleTimeout: () => {},
    onClaimed: (next: QuestRow) => claimed.push(next)
  });
  questRow.querySelector('button')?.click();
  assert.equal(claimed.length, 1);
  assert.equal(claimed[0], quest);
});

test('claim confirmation requires the card to show a claimed state', async () => {
  const fake = createDocument();
  const card = buildCard({
    id: 'quest-9',
    name: 'Confirm Quest',
    buttons: [{ label: '領取獎勵' }]
  });
  fake.body.appendChild(card);
  const context: ClaimContext = {
    document: fake.document,
    host: null,
    highlight: () => {}
  };
  const quest = { id: 'quest-9', name: 'Confirm Quest' };
  assert.equal(isClaimConfirmed(quest, context), false);
  card.appendChild(fake.createTextNode('已領取'));
  assert.equal(isClaimConfirmed(quest, context), false);
  const button = card.querySelector('button');
  assert.ok(button);
  if (button) button.textContent = '查看獎勵';
  assert.equal(isClaimConfirmed(quest, context), true);
  assert.equal(await waitForClaimConfirmation(quest, context, 100, 5), true);
  assert.equal(
    await waitForClaimConfirmation({ id: 'missing', name: 'Missing' }, context, 20, 5),
    false
  );
});

test('formatting helpers keep countdowns and reasons localized', () => {
  assert.equal(formatEta(0), '');
  assert.equal(formatEta(59), '0:59');
  assert.equal(formatEta(3661), '1:01:01');
  assert.equal(normalizeQuestName('「Star Valley」任務'), 'star valley');
  assert.equal(skipReasonText('enrollmentBlocked', t), '接取功能暫時封鎖');
  assert.equal(skipReasonText('unsupported:PLAY_ON_XBOX', t), '這種任務類型沒有自動化 (PLAY_ON_XBOX)');
});

test('the body observer debounces child-list changes and disconnects on stop', async () => {
  const fake = createDocument();
  const holder: { callback: MutationCallback | null } = { callback: null };
  const observed: Array<{ target: Node; options: MutationObserverInit }> = [];
  let disconnected = 0;
  let invalidations = 0;
  const observer = new BodyChildObserver(
    fake.document,
    () => {
      invalidations += 1;
    },
    10,
    (next) => {
      holder.callback = next;
      return {
        observe(target, options) {
          observed.push({ target, options });
        },
        disconnect() {
          disconnected += 1;
        }
      };
    }
  );

  observer.start();
  assert.equal(observed.length, 1);
  assert.equal(observed[0]?.options.childList, true);
  holder.callback?.([], {} as unknown as MutationObserver);
  holder.callback?.([], {} as unknown as MutationObserver);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(invalidations, 1);

  holder.callback?.([], {} as unknown as MutationObserver);
  observer.stop();
  assert.equal(disconnected, 1);
  await new Promise((resolve) => setTimeout(resolve, 25));
  assert.equal(invalidations, 1);
});

test('the built engine bundle leaves no quest state on window and registers one listener', () => {
  const bundle = readFileSync(join(root, 'dist', 'page', 'quest-code.js'), 'utf8');
  const listeners: string[] = [];
  const fakeWindow = {
    location: { origin: 'https://discord.com' },
    addEventListener(type: string) {
      listeners.push(type);
    },
    removeEventListener() {},
    postMessage() {}
  };
  const context = vm.createContext({
    window: fakeWindow,
    console: { info: () => {}, warn: () => {}, error: () => {} },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    URL,
    Date,
    Math
  });
  vm.runInContext(bundle, context, { filename: 'page/quest-code.js' });

  const leaked = Object.keys(fakeWindow).filter((key) => /quest|boring|^__/i.test(key));
  assert.deepEqual(leaked, []);
  assert.deepEqual(listeners, ['message']);
});
