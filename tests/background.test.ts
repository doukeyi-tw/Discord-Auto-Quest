import assert from 'node:assert/strict';
import { test } from 'node:test';
import { applyBadge, applyBadgeSafely, BADGES, type BadgeApi } from '../src/background/badge.ts';
import { isQuestStore, readClaimedStatus } from '../src/page/claim-status.ts';
import { PanelRouter, type PanelTab, type PanelTabsApi } from '../src/background/panel-injection.ts';
import { SafetyStateStore } from '../src/background/safety-state.ts';
import { isTrustedSender } from '../src/background/sender.ts';
import { isStaleLock, SESSION_STATE_KEY, TabStateStore } from '../src/background/session-state.ts';
import type { PanelControlMessage } from '../src/shared/runtime-messages.ts';

class FakeSessionStorage {
  data: Record<string, unknown> = {};

  async get(key: string): Promise<Record<string, unknown>> {
    return { [key]: this.data[key] };
  }

  async set(items: Record<string, unknown>): Promise<void> {
    Object.assign(this.data, items);
  }
}

test('runtime senders must come from a Discord tab', () => {
  assert.equal(
    isTrustedSender({ tab: { id: 1, url: 'https://discord.com/quest-home' } }),
    true
  );
  assert.equal(
    isTrustedSender({ tab: { id: 1 }, url: 'https://canary.discord.com/channels/@me' }),
    true
  );
  assert.equal(isTrustedSender({ tab: { id: 1, url: 'https://example.com/' } }), false);
  assert.equal(isTrustedSender({ tab: { url: 'https://discord.com/' } }), false);
  assert.equal(isTrustedSender({ url: 'https://discord.com/' }), false);
  assert.equal(isTrustedSender({ tab: { id: 1, url: 'http://discord.com/' } }), false);
});

test('claim status reads sync, promise, and collection quest stores', async () => {
  const syncStore = {
    getQuest: (id: string) =>
      id === 'quest-1'
        ? { id, userStatus: { claimedAt: '2026-12-25T15:00:00.000Z' } }
        : null
  };
  assert.deepEqual(await readClaimedStatus(syncStore, 'quest-1'), {
    found: true,
    claimed: true
  });
  assert.deepEqual(await readClaimedStatus(syncStore, 'missing'), {
    found: false,
    claimed: false
  });
  const promiseStore = {
    getQuest: async (id: string) => ({
      id,
      user_status: { claimed_at: null }
    })
  };
  assert.deepEqual(await readClaimedStatus(promiseStore, 'quest-2'), {
    found: true,
    claimed: false
  });
  const collectionStore = {
    quests: new Map([
      ['quest-3', { id: 'quest-3', user_status: { claimed_at: '2026-12-25T15:00:00.000Z' } }]
    ])
  };
  assert.deepEqual(await readClaimedStatus(collectionStore, 'quest-3'), {
    found: true,
    claimed: true
  });
  const getQuestsStore = {
    getQuests: () => [{ id: 'quest-4', userStatus: { claimedAt: '2026-12-25T15:00:00.000Z' } }]
  };
  assert.deepEqual(await readClaimedStatus(getQuestsStore, 'quest-4'), {
    found: true,
    claimed: true
  });
  const collectionOnly = {
    quests: new Map([['quest-5', { id: 'quest-5', userStatus: { claimedAt: 1700000000 } }]])
  };
  assert.equal(isQuestStore(collectionOnly), true);
  assert.equal(isQuestStore({ getQuest: () => null }), true);
  assert.equal(isQuestStore({ quests: 42 }), false);
  assert.deepEqual(await readClaimedStatus(collectionOnly, 'quest-5'), {
    found: true,
    claimed: true
  });
  const wrapped = {
    getQuest: () => ({ quest: { id: 'quest-6' }, userStatus: { claimedAt: '2026-01-01T00:00:00.000Z' } })
  };
  assert.deepEqual(await readClaimedStatus(wrapped, 'quest-6'), {
    found: true,
    claimed: true
  });
});

test('session state hydrates valid badge entries and persists updates', async () => {
  const storage = new FakeSessionStorage();
  storage.data[SESSION_STATE_KEY] = {
    '7': { badge: 'running' },
    '8': { badge: 'bogus' },
    nope: { badge: 'done' },
    '9': { badge: 'waiting' }
  };
  const store = new TabStateStore(storage);
  await store.hydrate();

  assert.equal(store.get(7)?.badge, 'running');
  assert.equal(store.get(8), undefined);
  assert.equal(store.get(9)?.badge, 'waiting');
  assert.deepEqual(store.entries().map(([tabId]) => tabId), [7, 9]);

  await store.setBadge(7, 'done', 1234);
  await store.remove(9);
  const restored = new TabStateStore(storage);
  await restored.hydrate();
  assert.equal(restored.get(7)?.badge, 'done');
  assert.equal(restored.get(9), undefined);
  assert.deepEqual(storage.data[SESSION_STATE_KEY], { '7': { badge: 'done', updatedAt: 1234 } });
});

test('session state serializes concurrent writes so the latest badge wins', async () => {
  class QueuedStorage {
    writes: Array<{ items: Record<string, unknown>; finish: () => void }> = [];
    data: Record<string, unknown> = {};

    async get(key: string): Promise<Record<string, unknown>> {
      return { [key]: this.data[key] };
    }

    set(items: Record<string, unknown>): Promise<void> {
      return new Promise((resolve) => {
        this.writes.push({ items, finish: resolve });
      });
    }
  }
  const storage = new QueuedStorage();
  const store = new TabStateStore(storage);
  const first = store.setBadge(1, 'running', 100);
  const second = store.setBadge(1, 'done', 200);
  await Promise.resolve();
  assert.equal(storage.writes.length, 1);
  storage.writes[0]?.finish();
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.equal(storage.writes.length, 2);
  storage.writes[1]?.finish();
  await Promise.all([first, second]);
  assert.deepEqual(storage.writes[1]?.items, {
    [SESSION_STATE_KEY]: { '1': { badge: 'done', updatedAt: 200 } }
  });
});

test('stale locks expire after 90 seconds while fresh locks stay valid', () => {
  assert.equal(isStaleLock({ badge: 'running', updatedAt: 1000 }, 1000 + 90_000), false);
  assert.equal(isStaleLock({ badge: 'running', updatedAt: 1000 }, 1000 + 90_001), true);
  assert.equal(isStaleLock({ badge: 'waiting', updatedAt: 1000 }, 1000 + 90_001), true);
  assert.equal(isStaleLock({ badge: 'done', updatedAt: 1000 }, 1000 + 500_000), false);
  assert.equal(isStaleLock({ badge: 'idle', updatedAt: 0 }, 500_000), false);
});

test('safety state persists cooldown, trips breakers once, and survives force reset', async () => {
  const storage = new FakeSessionStorage();
  const store = new SafetyStateStore(storage);
  let state = await store.reportRateLimit(5000, 1000);
  assert.equal(state.cooldownUntil, 5000);
  assert.equal(state.blockAutoStart, true);
  assert.equal(state.epoch, 1);

  state = await store.reportRateLimit(3000, 2000);
  assert.equal(state.cooldownUntil, 5000);
  assert.equal(state.blockAutoStart, true);

  state = await store.tripBreaker('E_AUTH_FAILED', 'expired', 2000);
  assert.equal(state.breaker?.code, 'E_AUTH_FAILED');
  assert.equal(state.breaker?.until, 2000 + 10 * 60 * 1000);
  assert.equal(state.blockAutoStart, true);

  state = await store.tripBreaker('E_FORBIDDEN', 'later', 3000);
  assert.equal(state.breaker?.code, 'E_AUTH_FAILED');
  assert.equal(state.breaker?.until, 2000 + 10 * 60 * 1000);

  state = await store.ackManualStart(4000);
  assert.equal(state.breaker?.code, 'E_AUTH_FAILED');
  assert.equal(state.cooldownUntil, 5000);
  assert.equal(state.blockAutoStart, true);

  state = await store.forceReset(4000);
  assert.equal(state.breaker?.code, 'E_AUTH_FAILED');
  assert.equal(state.cooldownUntil, 5000);
  assert.equal(state.blockAutoStart, true);

  state = await store.snapshot(10 * 60 * 1000 + 2001);
  assert.equal(state.breaker, null);
  assert.equal(state.cooldownUntil, 0);
  assert.equal(state.blockAutoStart, true);

  state = await store.ackManualStart(10 * 60 * 1000 + 2001);
  assert.equal(state.blockAutoStart, false);
  assert.equal(state.breaker, null);

  const reloaded = new SafetyStateStore(storage);
  const persisted = await reloaded.snapshot(10 * 60 * 1000 + 2001);
  assert.equal(persisted.blockAutoStart, false);
});

test('badges map every state to text and color, and update failures are logged', async () => {
  const calls: Array<{ text?: string; color?: string }> = [];
  const api: BadgeApi = {
    async setBadgeText(details) {
      calls.push({ text: details.text });
    },
    async setBadgeBackgroundColor(details) {
      calls.push({ color: details.color });
    }
  };
  await applyBadge(api, 3, 'running');
  assert.deepEqual(calls, [
    { text: BADGES.running.text },
    { color: BADGES.running.color }
  ]);
  calls.length = 0;
  await applyBadge(api, 3, 'idle');
  assert.deepEqual(calls, [{ text: '' }]);

  const warnings: string[] = [];
  const failing: BadgeApi = {
    async setBadgeText() {
      throw new Error('No tab with id 3');
    },
    async setBadgeBackgroundColor() {}
  };
  await applyBadgeSafely(failing, 3, 'error', (...args: unknown[]) => {
    warnings.push(args.map(String).join(' '));
  });
  assert.equal(warnings.length, 1);
  assert.match(warnings[0] ?? '', /No tab with id 3/);
});

function createRouter(options: {
  tabs: PanelTab[];
  ping?: (tabId: number) => Promise<unknown>;
  onRoute?: (tabId: number, message: PanelControlMessage) => void;
}): {
  router: PanelRouter;
  executed: number[];
  routed: Array<{ tabId: number; message: PanelControlMessage }>;
  warnings: string[];
  queries: Array<{ url: string[] }>;
} {
  const executed: number[] = [];
  const routed: Array<{ tabId: number; message: PanelControlMessage }> = [];
  const warnings: string[] = [];
  const queries: Array<{ url: string[] }> = [];
  const tabs: PanelTabsApi = {
    async query(query) {
      queries.push(query);
      return options.tabs;
    },
    async sendMessage(tabId, message) {
      if (message.type === 'PANEL_PING') {
        if (options.ping) return options.ping(tabId);
        throw new Error('Could not establish connection. Receiving end does not exist.');
      }
      routed.push({ tabId, message });
      options.onRoute?.(tabId, message);
      return undefined;
    }
  };
  const router = new PanelRouter({
    tabs,
    async executeScript(tabId) {
      executed.push(tabId);
    },
    warn(...args: unknown[]) {
      warnings.push(args.map(String).join(' '));
    }
  });
  return { router, executed, routed, warnings, queries };
}

test('the panel is injected on quest-home when no receiver answers the ping', async () => {
  const { router, executed, routed } = createRouter({
    tabs: [{ id: 1, url: 'https://discord.com/quest-home' }]
  });
  await router.sync(1, 'https://discord.com/quest-home');
  assert.deepEqual(executed, [1]);
  assert.deepEqual(routed, []);

  const alive = createRouter({
    tabs: [],
    ping: async () => ({ ok: true })
  });
  await alive.router.sync(2, 'https://discord.com/quest-home');
  assert.deepEqual(alive.executed, []);
  assert.deepEqual(alive.routed, [
    { tabId: 2, message: { type: 'ROUTE_CHANGED', onQuestPage: true } }
  ]);
});

test('leaving quest-home sends an off-route message and ignores missing receivers', async () => {
  const { router, routed, warnings } = createRouter({
    tabs: [{ id: 4, url: 'https://discord.com/channels/@me' }],
    onRoute: () => {
      throw new Error('Receiving end does not exist.');
    }
  });
  await router.sync(4, 'https://discord.com/channels/@me');
  assert.deepEqual(routed, [
    { tabId: 4, message: { type: 'ROUTE_CHANGED', onQuestPage: false } }
  ]);
  assert.deepEqual(warnings, []);

  const failing = createRouter({
    tabs: [],
    onRoute: () => {
      throw new Error('port closed');
    }
  });
  await failing.router.sync(5, 'https://discord.com/channels/@me');
  assert.equal(failing.warnings.length, 1);
  assert.match(failing.warnings[0] ?? '', /port closed/);
});

test('non-Discord URLs are ignored and startup only queries Discord tabs', async () => {
  const { router, executed, routed, queries } = createRouter({
    tabs: [
      { id: 10, url: 'https://discord.com/quest-home' },
      { id: 11, url: 'https://discord.com/channels/@me' }
    ]
  });
  await router.sync(9, 'https://example.com/quest-home');
  assert.deepEqual(executed, []);
  assert.deepEqual(routed, []);

  await router.syncOpenTabs();
  assert.equal(queries.length, 1);
  assert.equal(queries[0]?.url.length, 3);
  assert.deepEqual(executed, [10]);
  assert.deepEqual(routed, [
    { tabId: 11, message: { type: 'ROUTE_CHANGED', onQuestPage: false } }
  ]);
});
