import assert from 'node:assert/strict';
import { test } from 'node:test';
import { PAGE_MESSAGE_PREFIX, parseEngineToPanelMessage } from '../src/shared/protocol.ts';
import { normalizeQuest } from '../src/shared/normalize.ts';
import { normalizeSettings } from '../src/shared/settings.ts';
import { installQuestEngine } from '../src/page/quest-engine.ts';
import { apiPost, withTimeout } from '../src/page/quests/api.ts';
import {
  backoffDelay,
  isRateLimit,
  RateLimitGate,
  retryAfterMs
} from '../src/page/quests/backoff.ts';
import { enrollFailureReason, enrollQuest, isRegionLocked } from '../src/page/quests/enroll.ts';
import {
  CircuitBreakerError,
  DiagnosticError,
  QuestAccessSuspendedError,
  RateLimitPauseError
} from '../src/page/quests/errors.ts';
import {
  HeartbeatGate,
  processHeartbeatStep,
  resolveStreamKey
} from '../src/page/quests/heartbeat.ts';
import { runEngine } from '../src/page/quests/runner.ts';
import {
  bestProgressFor,
  findTask,
  hasCompletedAt,
  hasTrustedProgress,
  initializeQuestState,
  readServerProgress,
  unsupportedReasonOf
} from '../src/page/quests/state.ts';
import type { ApiClientLike, Stores } from '../src/page/quests/types.ts';
import { loadStores, readQuests } from '../src/page/discord/stores.ts';
import { webpackRequireFrom, type WebpackRequireLike } from '../src/page/discord/webpack.ts';
import {
  createTestDeps,
  heartbeatQuest,
  stateFor,
  storesFor,
  type VirtualClock
} from './harness.ts';

function runtimeWith(moduleCount: number): WebpackRequireLike {
  const cache: Record<string, { exports?: unknown }> = {};
  for (let index = 0; index < moduleCount; index++) cache[`m${index}`] = {};
  return Object.assign((_id: string) => undefined, { c: cache });
}

async function withFakeWebpack<T>(
  api: ApiClientLike,
  questStore: unknown,
  action: () => Promise<T>
): Promise<T> {
  const runtime = runtimeWith(12);
  runtime.c.m1 = { exports: { Z: questStore } };
  runtime.c.m2 = { exports: { A: { Bo: api } } };
  runtime.c.m3 = { exports: { U: { getCurrentUser: () => ({ id: '42' }) } } };
  runtime.c.m4 = { exports: { C: { getSortedPrivateChannels: () => [{ id: 'dm-channel' }] } } };
  runtime.c.m5 = { exports: { G: { getAllGuilds: () => ({}) } } };
  const holder = globalThis as { window?: unknown };
  const previous = holder.window;
  holder.window = { webpackChunkdiscord_app: [[['chunk'], {}, runtime]] };
  try {
    return await action();
  } finally {
    if (previous === undefined) delete holder.window;
    else holder.window = previous;
  }
}

test('the runtime is read from the bootstrap chunk, not by pushing one', () => {
  const runtime = runtimeWith(12);
  assert.equal(webpackRequireFrom([[['chunk'], {}, runtime]]), runtime);
});

test('a bootstrap that is not ready yet is rejected instead of half-used', () => {
  assert.equal(webpackRequireFrom([[['chunk'], {}, runtimeWith(3)]]), null);
  assert.equal(webpackRequireFrom([[['chunk'], {}, {}]]), null);
  assert.equal(webpackRequireFrom([]), null);
  assert.equal(webpackRequireFrom(undefined), null);
});

test('module discovery survives renamed exports and prototype methods', () => {
  class SingularQuestStore {
    quests = new Map();
    getQuest(questId: string) {
      return { id: questId };
    }
  }
  const api = {
    get: async () => ({}),
    post: async () => ({})
  };
  const runtime = runtimeWith(1);
  runtime.c.m1 = { exports: { Z: new SingularQuestStore() } };
  runtime.c.m2 = { exports: { Q: api } };
  runtime.c.m3 = { exports: { X: { getSortedPrivateChannels: () => [] } } };
  runtime.c.m4 = { exports: { Y: { getCurrentUser: () => ({ id: '42' }) } } };
  runtime.c.m5 = { exports: { W: { getAllGuilds: () => ({}) } } };

  const stores = loadStores(runtime);
  assert.ok(stores.QuestsStore.getQuest);
  assert.equal(stores.QuestsStore.getQuest?.('q1') instanceof Promise, false);
  assert.equal(stores.api, api);
  assert.ok(stores.ChannelStore);
  assert.ok(stores.GuildChannelStore);
  assert.ok(stores.UserStore);
});

test('the API wrapper accepts the legacy Bo and tn keys', () => {
  const api = { get: async () => ({}), post: async () => ({}) };
  const runtime = runtimeWith(1);
  runtime.c.m1 = { exports: { QuestStore: { getQuests: () => [] } } };
  runtime.c.m2 = { exports: { A: { tn: api } } };
  const stores = loadStores(runtime);
  assert.equal(stores.api, api);
});

test('readQuests handles plain objects, arrays, getQuests and the API fallback', async () => {
  const deps = createTestDeps();
  const raw = {
    id: 'fallback-quest',
    config: {
      quest_name: 'Fallback Quest',
      expires_at: '2030-01-01T00:00:00.000Z',
      task_config_v2: { tasks: { WATCH_VIDEO: { target: 60 } } }
    },
    user_status: { enrolled_at: '2026-01-01T00:00:00.000Z', progress: {} }
  };
  let getCalls = 0;
  const api: ApiClientLike = {
    async get() {
      getCalls += 1;
      return {
        body: {
          quests: [raw],
          is_quest_access_suspended: true,
          quest_access_suspended_until: '2030-01-02T00:00:00.000Z'
        }
      };
    },
    async post() {
      return {};
    }
  };
  const brokenStore = {
    quests: 42,
    getQuest: () => null
  };
  const fallback = await readQuests(
    {
      api,
      QuestsStore: brokenStore,
      ChannelStore: null,
      GuildChannelStore: null,
      UserStore: null
    },
    deps
  );
  assert.equal(fallback.quests.length, 1);
  assert.equal(fallback.quests[0]?.id, 'fallback-quest');
  assert.equal(fallback.access.isSuspended, true);
  assert.equal(getCalls, 1);

  let storeGetCalls = 0;
  const arrayStore = {
    getQuests: () => {
      storeGetCalls += 1;
      return [raw];
    }
  };
  const fromGetter = await readQuests(
    {
      api,
      QuestsStore: arrayStore,
      ChannelStore: null,
      GuildChannelStore: null,
      UserStore: null
    },
    deps
  );
  assert.equal(fromGetter.quests.length, 1);
  assert.equal(storeGetCalls, 1);
  assert.equal(getCalls, 2);
  assert.equal(fromGetter.access.isSuspended, true);

  const plainObject = await readQuests(
    {
      api,
      QuestsStore: { quests: { one: raw } },
      ChannelStore: null,
      GuildChannelStore: null,
      UserStore: null
    },
    deps
  );
  assert.equal(plainObject.quests[0]?.id, 'fallback-quest');
  assert.equal(getCalls, 3);

  const failingApi: ApiClientLike = {
    async get() {
      throw new Error('network down');
    },
    async post() {
      return {};
    }
  };
  await assert.rejects(
    readQuests(
      {
        api: failingApi,
        QuestsStore: { quests: new Map([['bad', { id: 'bad id!' }]]) },
        ChannelStore: null,
        GuildChannelStore: null,
        UserStore: null
      },
      deps
    ),
    /could not be normalized/
  );
});

test('OR task configs read the best progress and snake_case fields normalize', () => {
  const raw = {
    id: 'or-quest',
    config: {
      quest_name: 'OR Quest',
      expires_at: '2030-01-01T00:00:00.000Z',
      task_config_v2: {
        join_operator: 'or',
        tasks: {
          WATCH_VIDEO: { target: 100 },
          PLAY_ON_DESKTOP: { target: 100 }
        }
      }
    },
    user_status: {
      enrolled_at: '2026-01-01T00:00:00.000Z',
      claimed_at: null,
      completed_at: null,
      progress: {
        WATCH_VIDEO: { value: 60 },
        PLAY_ON_DESKTOP: 30
      }
    }
  };
  const quest = normalizeQuest(raw);
  assert.ok(quest);
  const task = findTask(quest);
  assert.ok(task);
  assert.equal(task.type, 'WATCH_VIDEO');
  assert.equal(bestProgressFor(quest, task), 60);
  assert.equal(
    readServerProgress(
      {
        quest_user_status: {
          progress: { PLAY_ON_DESKTOP: { value: 80 } }
        }
      },
      task,
      quest
    ),
    80
  );
  assert.equal(
    hasTrustedProgress({ progress: { WATCH_VIDEO: { value: 70 } } }, task),
    true
  );
  assert.equal(
    hasTrustedProgress({ progress: { PLAY_ON_DESKTOP: { value: 70 } } }, task),
    false
  );

  const andQuest = normalizeQuest({
    ...raw,
    id: 'and-quest',
    config: {
      ...raw.config,
      task_config_v2: {
        join_operator: 'and',
        tasks: raw.config.task_config_v2.tasks
      }
    }
  });
  assert.ok(andQuest);
  assert.equal(findTask(andQuest), null);
  assert.match(unsupportedReasonOf(andQuest), /^unsupported:AND /);
});

test('heartbeat requests carry stream_key, application_id and terminal', async () => {
  const clock: VirtualClock = { t: 0 };
  const deps = createTestDeps({ clock });
  const raw = {
    id: 'stream-quest',
    config: {
      messages: { questName: 'Stream Quest' },
      taskConfig: {
        tasks: {
          STREAM_ON_DESKTOP: {
            target: 100,
            applications: [{ id: 'app-123' }]
          }
        }
      }
    },
    userStatus: { enrolledAt: '2026-01-01T00:00:00.000Z', progress: {} }
  };
  const bodies: unknown[] = [];
  const api: ApiClientLike = {
    async post(request) {
      bodies.push(request.body);
      if ((request.body as { terminal?: boolean }).terminal === true) return { body: {} };
      return {
        body: {
          quest_user_status: {
            progress: { STREAM_ON_DESKTOP: { value: 100 } },
            completed_at: null
          }
        }
      };
    }
  };
  const state = stateFor(raw);
  await processHeartbeatStep(state, storesFor(api, raw), deps);

  assert.equal(bodies.length, 2);
  assert.deepEqual(bodies[0], {
    stream_key: 'call:dm-channel:42',
    application_id: 'app-123',
    terminal: false
  });
  assert.deepEqual(bodies[1], {
    stream_key: 'call:dm-channel:42',
    application_id: 'app-123',
    terminal: true
  });
  assert.equal(state.completed, true);
});

test('heartbeat posts for the same stream key are serialized with a two second gap', async () => {
  const clock: VirtualClock = { t: 0 };
  const gate = new HeartbeatGate(
    {
      now: () => clock.t,
      sleep: async (ms) => {
        clock.t += ms;
      }
    },
    2000
  );
  const starts: number[] = [];
  await Promise.all([
    gate.run('stream-a', async () => {
      starts.push(clock.t);
    }),
    gate.run('stream-a', async () => {
      starts.push(clock.t);
    })
  ]);
  assert.equal(starts.length, 2);
  assert.ok((starts[1] ?? 0) - (starts[0] ?? 0) >= 2000);
});

test('enroll sends the full body and falls back to the legacy body on 400', async () => {
  const raw = {
    id: 'enroll-quest',
    traffic_metadata_sealed: 'sealed-token',
    config: {
      messages: { questName: 'Enroll Quest' },
      taskConfig: { tasks: { WATCH_VIDEO: { target: 60 } } }
    },
    userStatus: {}
  };
  const quest = normalizeQuest(raw);
  assert.ok(quest);
  const bodies: unknown[] = [];
  const api: ApiClientLike = {
    async post(request) {
      bodies.push(request.body);
      if (bodies.length === 1) {
        const error = new Error('bad request') as Error & { status: number };
        error.status = 400;
        throw error;
      }
      return { body: {} };
    }
  };
  const result = await enrollQuest(api, quest);
  assert.equal(result.ok, true);
  assert.deepEqual(bodies[0], {
    platform: 0,
    location: 11,
    is_targeted: false,
    metadata_sealed: null,
    traffic_metadata_sealed: 'sealed-token'
  });
  assert.deepEqual(bodies[1], { location: 11 });
  assert.equal(isRegionLocked({ status: 451 }), true);
  assert.equal(isRegionLocked({ status: 500 }), false);
  assert.match(enrollFailureReason({ status: 403, body: { message: 'no' } }), /HTTP 403/);
});

test('a 429 retry_after floor is never truncated by the exponential cap', () => {
  const delay = backoffDelay({ status: 429, body: { retry_after: 200 } }, 1, () => 0);
  assert.ok(delay >= 200000, `expected at least 200000ms, got ${delay}`);
  assert.equal(retryAfterMs({ status: 429, headers: { 'Retry-After': '3' } }), 3000);
  assert.equal(isRateLimit({ status: 429 }), true);
  assert.ok(backoffDelay({ status: 429, body: { retry_after: 1 } }, 1, () => 0) >= 1500);
});

test('the rate limit gate rechecks an extended deadline and stops when cancelled', async () => {
  const clock = {
    t: 0,
    now: () => clock.t,
    random: () => 0,
    sleep: async (ms: number) => {
      clock.t += ms;
      if (clock.t === 5000) gate.note({ status: 429, body: { retry_after: 5 } });
    }
  };
  const gate = new RateLimitGate(clock);
  gate.note({ status: 429, body: { retry_after: 5 } });
  await gate.wait();
  assert.equal(clock.t, 10000);

  let cancelled = false;
  const cancelledClock = {
    t: 0,
    now: () => cancelledClock.t,
    random: () => 0,
    sleep: async (ms: number) => {
      cancelledClock.t += ms;
      cancelled = true;
    },
    isCancelled: () => cancelled
  };
  const cancelledGate = new RateLimitGate(cancelledClock);
  cancelledGate.note({ status: 429, body: { retry_after: 30 } });
  await cancelledGate.wait();
  assert.equal(cancelled, true);
});

test('completedAt requires a real timestamp and stream keys require the current user', () => {
  assert.equal(hasCompletedAt({ completed_at: '' }), false);
  assert.equal(hasCompletedAt({ completed_at: null }), false);
  assert.equal(hasCompletedAt({ completed_at: '2026-01-01T00:00:00.000Z' }), true);
  assert.equal(
    hasCompletedAt({ quest_user_status: { completedAt: '2026-01-01T00:00:00.000Z' } }),
    true
  );
  const state = stateFor(heartbeatQuest(10));
  assert.throws(
    () =>
      resolveStreamKey(state, {
        ...storesFor({ async post() { return {}; } }, heartbeatQuest(10)),
        UserStore: null
      }),
    /current user/
  );
});

test('a request timeout rejects and does not leak a late rejection', async () => {
  const late = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('late failure')), 25);
  });
  await assert.rejects(withTimeout(late, 10, 'late request'), /timed out after 10ms/);
  await new Promise((resolve) => setTimeout(resolve, 40));
  const secondLate = new Promise<never>((_, reject) => {
    setTimeout(() => reject(new Error('second late failure')), 25);
  });
  await assert.rejects(
    apiPost(
      {
        post: () => secondLate
      },
      { url: '/slow' },
      10
    ),
    /timed out/
  );
});

test('suspended quest access stops the engine before running quests', async () => {
  const api = {
    get: async () => ({
      body: {
        quests: [],
        is_quest_access_suspended: true,
        quest_access_suspended_until: '2030-01-02T00:00:00.000Z'
      }
    }),
    post: async () => ({})
  };
  const questStore = {
    quests: new Map(),
    getQuest: () => null
  };
  await withFakeWebpack(api, questStore, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings(undefined)),
      (error: unknown) => error instanceof QuestAccessSuspendedError
    );
    assert.equal(
      deps.messages.some((message) => message.type === 'QUEST_LIST'),
      false
    );
  });
});

test('autoRescan emits QUEST_IDLE with a 5 minute next scan and stops cleanly', async () => {
  const api: ApiClientLike = {
    get: async () => ({ body: { quests: [] } }),
    post: async () => ({})
  };
  const questStore = { quests: new Map(), getQuest: () => null };
  await withFakeWebpack(api, questStore, async () => {
    let stop = false;
    const deps = createTestDeps({ isCancelled: () => stop });
    const baseEmit = deps.emit;
    deps.emit = (message) => {
      baseEmit(message);
      if (message.type === 'QUEST_IDLE') stop = true;
    };
    await runEngine(deps, normalizeSettings({ autoRescan: true, autoEnroll: false }));
    const idle = deps.messages.find((message) => message.type === 'QUEST_IDLE');
    assert.ok(idle && idle.type === 'QUEST_IDLE');
    if (idle && idle.type === 'QUEST_IDLE') {
      assert.equal(idle.data.nextScanAt, 5 * 60 * 1000);
    }
    const done = deps.messages.find((message) => message.type === 'QUEST_DONE');
    assert.ok(done && done.type === 'QUEST_DONE');
    if (done && done.type === 'QUEST_DONE') {
      assert.equal(done.data.status, 'CANCELLED');
    }
  });
});

test('a malformed suspension timestamp still stops the engine', async () => {
  const api: ApiClientLike = {
    get: async () => ({
      body: {
        quests: [],
        is_quest_access_suspended: false,
        quest_access_suspended_until: 'not-a-date'
      }
    }),
    post: async () => ({})
  };
  await withFakeWebpack(api, { quests: new Map(), getQuest: () => null }, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings({ autoRescan: false })),
      (error: unknown) => error instanceof QuestAccessSuspendedError
    );
  });
});

test('enrollmentBlockedUntil prevents enroll requests and labels pending quests', async () => {
  const raw = {
    id: 'blocked-quest',
    config: {
      messages: { questName: 'Blocked Quest' },
      expiresAt: '2030-01-01T00:00:00.000Z',
      taskConfig: { tasks: { WATCH_VIDEO: { target: 60 } } }
    },
    userStatus: {}
  };
  const questStore = {
    quests: new Map([['blocked-quest', raw]]),
    getQuest: () => raw,
    questEnrollmentBlockedUntil: '2030-01-02T00:00:00.000Z'
  };
  let postCalls = 0;
  const api: ApiClientLike = {
    get: async () => ({ body: { quests: [] } }),
    post: async () => {
      postCalls += 1;
      return {};
    }
  };
  await withFakeWebpack(api, questStore, async () => {
    const deps = createTestDeps();
    await runEngine(deps, normalizeSettings({ autoEnroll: true, autoRescan: false }));
    assert.equal(postCalls, 0);
    const list = deps.messages.find((message) => message.type === 'QUEST_LIST');
    assert.ok(list && list.type === 'QUEST_LIST');
    if (list && list.type === 'QUEST_LIST') {
      const row = list.data.find((item) => item.id === 'blocked-quest');
      assert.ok(row);
      assert.equal(row?.ineligible, true);
      assert.equal(row?.reason, 'enrollmentBlocked');
    }
  });
});

test('the engine lists claimed, completed-unclaimed, expired, and unsupported quests', async () => {
  const quests = new Map<string, unknown>([
    [
      'claimed-quest',
      {
        id: 'claimed-quest',
        config: {
          messages: { questName: 'Claimed Quest' },
          expiresAt: '2030-01-01T00:00:00.000Z',
          taskConfig: { tasks: { WATCH_VIDEO: { target: 60 } } }
        },
        userStatus: {
          claimed_at: '2026-01-01T00:00:00.000Z',
          completed_at: '2026-01-01T00:00:00.000Z'
        }
      }
    ],
    [
      'completed-quest',
      {
        id: 'completed-quest',
        config: {
          messages: { questName: 'Completed Quest' },
          expiresAt: '2030-01-01T00:00:00.000Z',
          taskConfig: { tasks: { WATCH_VIDEO: { target: 60 } } }
        },
        userStatus: {
          completed_at: '2026-01-01T00:00:00.000Z',
          progress: { WATCH_VIDEO: 60 }
        }
      }
    ],
    [
      'expired-quest',
      {
        id: 'expired-quest',
        config: {
          messages: { questName: 'Expired Quest' },
          expiresAt: '1969-12-31T00:00:00.000Z',
          taskConfig: { tasks: { WATCH_VIDEO: { target: 60 } } }
        },
        userStatus: {}
      }
    ],
    [
      'unsupported-quest',
      {
        id: 'unsupported-quest',
        config: {
          messages: { questName: 'Unsupported Quest' },
          expiresAt: '2030-01-01T00:00:00.000Z',
          taskConfig: { tasks: { PLAY_ON_XBOX: { target: 60 } } }
        },
        userStatus: {}
      }
    ]
  ]);
  let postCalls = 0;
  const api: ApiClientLike = {
    get: async () => ({ body: { quests: [] } }),
    post: async () => {
      postCalls += 1;
      return {};
    }
  };
  await withFakeWebpack(
    api,
    { quests, getQuest: (id: string) => quests.get(id) ?? null },
    async () => {
      const deps = createTestDeps();
      await runEngine(
        deps,
        normalizeSettings({ autoEnroll: false, autoRescan: false })
      );
      assert.equal(postCalls, 0);
      const list = deps.messages.find((message) => message.type === 'QUEST_LIST');
      assert.ok(list && list.type === 'QUEST_LIST');
      if (list && list.type === 'QUEST_LIST') {
        const byId = new Map(list.data.map((item) => [item.id, item]));
        assert.equal(byId.get('claimed-quest')?.claimed, true);
        assert.equal(byId.get('claimed-quest')?.completed, true);
        assert.equal(byId.get('completed-quest')?.completed, true);
        assert.equal(byId.get('completed-quest')?.claimed, false);
        assert.equal(byId.get('completed-quest')?.skipped, undefined);
        assert.equal(byId.get('expired-quest')?.skipped, true);
        assert.equal(byId.get('expired-quest')?.reason, 'expired');
        assert.equal(byId.get('unsupported-quest')?.skipped, true);
      }
    }
  );
});

test('the engine entry emits a cancellation before start and removes its listener', () => {
  const listeners = new Set<(event: MessageEvent) => void>();
  const posted: unknown[] = [];
  const fakeWindow = {
    location: { origin: 'https://discord.com' },
    addEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === 'message') listeners.delete(listener);
    },
    postMessage(message: unknown) {
      posted.push(message);
    }
  };
  installQuestEngine(fakeWindow as unknown as Window);
  assert.equal(listeners.size, 1);

  for (const listener of listeners) {
    listener({
      source: fakeWindow,
      data: { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL' }
    } as unknown as MessageEvent);
  }

  assert.equal(listeners.size, 0);
  const parsed = parseEngineToPanelMessage(posted[0]);
  assert.equal(parsed?.type, 'QUEST_DONE');
  if (parsed?.type === 'QUEST_DONE') {
    assert.equal(parsed.data.status, 'CANCELLED');
  }
});

test('initializeQuestState respects completedAt and best OR progress', () => {
  const quest = normalizeQuest({
    id: 'completed-quest',
    config: {
      task_config_v2: { tasks: { WATCH_VIDEO: { target: 10 } } }
    },
    user_status: { completed_at: '2026-01-01T00:00:00.000Z', progress: { WATCH_VIDEO: 10 } }
  });
  assert.ok(quest);
  const state = initializeQuestState(quest);
  assert.equal(state.completed, true);
  assert.equal(state.secondsNeeded, 10);
  const claimed = normalizeQuest({
    id: 'claimed-quest',
    config: {
      task_config_v2: { tasks: { WATCH_VIDEO: { target: 10 } } }
    },
    user_status: { claimed_at: '2026-01-01T00:00:00.000Z' }
  });
  assert.ok(claimed);
  assert.equal(initializeQuestState(claimed).completed, true);
  const stores: Stores = storesFor({ async post() { return {}; } }, {});
  assert.ok(stores.api);
  assert.equal(stateFor(heartbeatQuest(1)).taskType, 'STREAM_ON_DESKTOP');
});

function enrolledHeartbeatQuest(): unknown {
  return {
    id: 'quest-heartbeat',
    config: {
      messages: { questName: 'Heartbeat Quest' },
      expiresAt: '2030-01-01T00:00:00.000Z',
      taskConfig: { tasks: { STREAM_ON_DESKTOP: { target: 100 } } }
    },
    userStatus: { enrolledAt: '2026-01-01T00:00:00.000Z', progress: {} }
  };
}

test('a 401 response trips the circuit breaker once and skips the terminal heartbeat', async () => {
  const raw = enrolledHeartbeatQuest();
  let postCalls = 0;
  const api: ApiClientLike = {
    async get() {
      return { body: { quests: [] } };
    },
    async post() {
      postCalls += 1;
      throw Object.assign(new Error('Unauthorized'), { status: 401 });
    }
  };
  const store = { quests: new Map([['quest-heartbeat', raw]]), getQuest: () => raw };
  await withFakeWebpack(api, store, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings({ autoEnroll: false, autoRescan: false })),
      (error: unknown) =>
        error instanceof CircuitBreakerError && error.code === 'E_AUTH_FAILED'
    );
    assert.equal(postCalls, 1);
    assert.equal(
      deps.messages.some((message) => message.type === 'QUEST_IDLE'),
      false
    );
    const phases = deps.messages.filter((message) => message.type === 'QUEST_PHASE');
    assert.deepEqual(
      phases.map((message) => (message.type === 'QUEST_PHASE' ? message.data.phase : '')),
      ['scanning', 'running']
    );
  });
});

test('a 403 while enrolling stops the whole batch instead of marking region locked', async () => {
  const raw = {
    id: 'pending-quest',
    config: {
      messages: { questName: 'Pending Quest' },
      expiresAt: '2030-01-01T00:00:00.000Z',
      taskConfig: { tasks: { WATCH_VIDEO: { target: 60 } } }
    },
    userStatus: {}
  };
  let postCalls = 0;
  const api: ApiClientLike = {
    async get() {
      return { body: { quests: [] } };
    },
    async post() {
      postCalls += 1;
      throw Object.assign(new Error('Forbidden'), { status: 403 });
    }
  };
  const store = { quests: new Map([['pending-quest', raw]]), getQuest: () => raw };
  await withFakeWebpack(api, store, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings({ autoEnroll: true, autoRescan: false })),
      (error: unknown) =>
        error instanceof CircuitBreakerError && error.code === 'E_FORBIDDEN'
    );
    assert.equal(postCalls, 1);
  });
});

test('429 responses pause the run after three retries and skip auto rescan', async () => {
  const raw = enrolledHeartbeatQuest();
  let postCalls = 0;
  const api: ApiClientLike = {
    async get() {
      return { body: { quests: [] } };
    },
    async post() {
      postCalls += 1;
      throw Object.assign(new Error('Too Many Requests'), {
        status: 429,
        body: { retry_after: 1 }
      });
    }
  };
  const store = { quests: new Map([['quest-heartbeat', raw]]), getQuest: () => raw };
  await withFakeWebpack(api, store, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings({ autoEnroll: false, autoRescan: true })),
      (error: unknown) => error instanceof RateLimitPauseError && error.retries === 3
    );
    assert.equal(postCalls, 3);
    assert.equal(
      deps.messages.some((message) => message.type === 'QUEST_IDLE'),
      false
    );
  });
});

test('a 429 while enrolling pauses immediately instead of retrying the batch', async () => {
  const raw = {
    id: 'pending-quest',
    config: {
      messages: { questName: 'Pending Quest' },
      expiresAt: '2030-01-01T00:00:00.000Z',
      taskConfig: { tasks: { WATCH_VIDEO: { target: 60 } } }
    },
    userStatus: {}
  };
  let postCalls = 0;
  const api: ApiClientLike = {
    async get() {
      return { body: { quests: [] } };
    },
    async post() {
      postCalls += 1;
      throw Object.assign(new Error('Too Many Requests'), {
        status: 429,
        body: { retry_after: 2 }
      });
    }
  };
  const store = { quests: new Map([['pending-quest', raw]]), getQuest: () => raw };
  await withFakeWebpack(api, store, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings({ autoEnroll: true, autoRescan: false })),
      (error: unknown) => error instanceof RateLimitPauseError && error.retries === 1
    );
    assert.equal(postCalls, 1);
  });
});

test('retryAfterMs reads Headers instances, HTTP dates and body seconds', () => {
  const headers = new Headers({ 'Retry-After': '2' });
  assert.equal(retryAfterMs({ status: 429, headers }), 2000);
  const now = Date.parse('2015-10-21T07:27:58Z');
  assert.equal(
    retryAfterMs(
      { status: 429, headers: { 'Retry-After': 'Wed, 21 Oct 2015 07:28:00 GMT' } },
      now
    ),
    2000
  );
  assert.equal(retryAfterMs({ status: 429, body: { retry_after: 1.5 } }), 1500);
});

test('an in-flight request latch prevents overlapping retries after a timeout', async () => {
  let calls = 0;
  const first = {
    resolve: null as ((value: unknown) => void) | null
  };
  const api: ApiClientLike = {
    async post() {
      calls += 1;
      if (calls === 1) {
        return new Promise((resolve) => {
          first.resolve = resolve;
        });
      }
      return { ok: true };
    }
  };
  await assert.rejects(apiPost(api, { url: '/quests/q/heartbeat' }, 10), /timed out/);
  await assert.rejects(apiPost(api, { url: '/quests/q/heartbeat' }, 10), /still in flight/);
  assert.equal(calls, 1);
  first.resolve?.({});
  await new Promise((resolve) => setTimeout(resolve, 0));
  assert.deepEqual(await apiPost(api, { url: '/quests/q/heartbeat' }, 50), { ok: true });
  assert.equal(calls, 2);
});

test('three consecutive timeouts stop the run with a diagnostic code', async () => {
  const raw = enrolledHeartbeatQuest();
  let postCalls = 0;
  const api: ApiClientLike = {
    async get() {
      return { body: { quests: [] } };
    },
    async post() {
      postCalls += 1;
      throw new Error('POST /heartbeat timed out after 10ms');
    }
  };
  const store = { quests: new Map([['quest-heartbeat', raw]]), getQuest: () => raw };
  await withFakeWebpack(api, store, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings({ autoEnroll: false, autoRescan: true })),
      (error: unknown) =>
        error instanceof DiagnosticError && error.code === 'E_NETWORK_TIMEOUT'
    );
    assert.equal(postCalls, 3);
    assert.equal(
      deps.messages.some((message) => message.type === 'QUEST_IDLE'),
      false
    );
  });
});

test('store quests still refresh API access state and reject when access is suspended', async () => {
  const raw = enrolledHeartbeatQuest();
  const api: ApiClientLike = {
    async get() {
      return {
        body: {
          quests: [],
          is_quest_access_suspended: true,
          quest_access_suspended_until: '2030-01-02T00:00:00.000Z'
        }
      };
    },
    async post() {
      return {};
    }
  };
  const store = { quests: new Map([['quest-heartbeat', raw]]), getQuest: () => raw };
  await withFakeWebpack(api, store, async () => {
    const deps = createTestDeps();
    await assert.rejects(
      runEngine(deps, normalizeSettings({ autoEnroll: false, autoRescan: false })),
      (error: unknown) => error instanceof QuestAccessSuspendedError
    );
  });
});

test('an empty quest store never turns an API failure into no active quests', async () => {
  const deps = createTestDeps();
  const api: ApiClientLike = {
    async get() {
      throw new Error('network down');
    },
    async post() {
      return {};
    }
  };
  await assert.rejects(
    readQuests(
      {
        api,
        QuestsStore: { quests: new Map(), getQuest: () => null },
        ChannelStore: null,
        GuildChannelStore: null,
        UserStore: null
      },
      deps
    ),
    /network down/
  );
});

test('generic 403 responses are not treated as region locks', () => {
  assert.equal(isRegionLocked({ status: 403 }), false);
  assert.equal(isRegionLocked({ status: 451 }), true);
  assert.equal(isRegionLocked({ status: 403, body: { message: 'Not available in your region' } }), true);
});

test('the engine entry emits QUEST_STARTED and scanning before waiting for webpack', async () => {
  const listeners = new Set<(event: MessageEvent) => void>();
  const posted: unknown[] = [];
  const fakeWindow = {
    location: { origin: 'https://discord.com', pathname: '/quest-home' },
    addEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === 'message') listeners.add(listener);
    },
    removeEventListener(type: string, listener: (event: MessageEvent) => void) {
      if (type === 'message') listeners.delete(listener);
    },
    postMessage(message: unknown) {
      posted.push(message);
    }
  };
  const holder = globalThis as { window?: unknown };
  const previousWindow = holder.window;
  holder.window = fakeWindow;
  try {
    installQuestEngine(fakeWindow as unknown as Window);
    for (const listener of listeners) {
      listener({
        source: fakeWindow,
        data: {
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_START',
          data: { settings: normalizeSettings({ autoEnroll: false, autoRescan: false }) }
        }
      } as unknown as MessageEvent);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
    const parsed = posted.map((message) => parseEngineToPanelMessage(message));
    assert.ok(parsed.some((message) => message?.type === 'QUEST_STARTED'));
    assert.ok(
      parsed.some(
        (message) => message?.type === 'QUEST_PHASE' && message.data.phase === 'scanning'
      )
    );
    for (const listener of listeners) {
      listener({
        source: fakeWindow,
        data: { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL' }
      } as unknown as MessageEvent);
    }
    await new Promise((resolve) => setTimeout(resolve, 0));
  } finally {
    if (previousWindow === undefined) delete holder.window;
    else holder.window = previousWindow;
  }
});
