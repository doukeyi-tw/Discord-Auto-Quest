import assert from 'node:assert/strict';
import { test } from 'node:test';
import { backoffDelay } from '../src/page/quests/backoff.ts';
import { runQuest } from '../src/page/quests/runner.ts';
import {
  createTestConfig,
  createTestDeps,
  heartbeatQuest,
  heartbeatServer,
  stateFor,
  storesFor,
  videoQuest,
  videoServer,
  type VirtualClock
} from './harness.ts';

const TARGET = 700;

async function runVideo(options: {
  cap: number;
  overrides?: Parameters<typeof createTestConfig>[0];
  random?: number;
}): Promise<{ steps: number; seconds: number; completed: boolean; cap: number }> {
  const clock: VirtualClock = { t: 0 };
  const deps = createTestDeps({ clock, random: options.random ?? 0.5 });
  const config = createTestConfig(options.overrides);
  const quest = videoQuest(TARGET);
  const server = videoServer({ target: TARGET, cap: options.cap });
  const state = stateFor(quest);

  await runQuest(state, storesFor(server, quest), deps, config);

  return {
    steps: server.requests,
    seconds: clock.t / 1000,
    completed: state.completed,
    cap: state.videoCap
  };
}

const SCENARIOS = [
  {
    label: '舊版基線（2→10，每步 +1）',
    cap: 10,
    overrides: { videoSpeedGrowth: 1, videoSpeedMax: 10, videoProbe: false }
  },
  {
    label: '只換乘法爬坡',
    cap: 10,
    overrides: { videoSpeedGrowth: 1.5, videoSpeedMax: 10, videoProbe: false }
  },
  {
    label: '現行（探測開）／伺服器給 10',
    cap: 10,
    overrides: {}
  },
  {
    label: '現行（探測開）／伺服器給 20',
    cap: 20,
    overrides: {}
  }
];

test('video pacing: ramp and probe cost, measured on the real loop', async () => {
  const rows = [];

  for (const scenario of SCENARIOS) {
    const result = await runVideo({ cap: scenario.cap, overrides: scenario.overrides });
    assert.equal(result.completed, true, `${scenario.label} should finish`);
    rows.push({ ...scenario, ...result });
  }

  console.log(`\n  影片任務 ${TARGET}s，假設伺服器上限見「cap」欄`);
  console.log(`  ${'情境'.padEnd(34)} cap  步數  模擬秒數  相對基線`);
  const [baseline, multiplicative, currentTen, currentTwenty] = rows;
  if (!baseline || !multiplicative || !currentTen || !currentTwenty) {
    throw new Error('Expected four pacing scenarios');
  }

  for (const row of rows) {
    const delta = ((row.seconds - baseline.seconds) / baseline.seconds) * 100;
    console.log(
      `  ${row.label.padEnd(32)} ${String(row.cap).padStart(3)}  ${String(row.steps).padStart(4)}  ` +
        `${row.seconds.toFixed(0).padStart(7)}s  ${delta === 0 ? '—' : `${delta.toFixed(1)}%`}`
    );
  }
  console.log('');

  assert.deepEqual(
    rows.map((row) => row.steps),
    [74, 73, 73, 42],
    'pacing baseline steps changed'
  );
  assert.ok(multiplicative.seconds <= baseline.seconds, 'ramp must not lose ground');
  assert.ok(currentTen.steps <= baseline.steps + 2, 'a refused probe must cost at most a step or two');
  assert.ok(
    currentTwenty.steps < baseline.steps * 0.75,
    'an accepted probe must cut the run substantially'
  );
});

test('a rate limit must not pin the video speed for the rest of the quest', async () => {
  const clock: VirtualClock = { t: 0 };
  const deps = createTestDeps({ clock });
  const quest = videoQuest(TARGET);
  let progress = 0;
  let calls = 0;

  const server = {
    requests: 0,
    async post(request: { url: string; body?: unknown }): Promise<unknown> {
      this.requests += 1;
      calls += 1;
      if (calls === 3) {
        const error = new Error('rate limited') as Error & {
          status: number;
          body: { retry_after: number };
        };
        error.status = 429;
        error.body = { retry_after: 1 };
        throw error;
      }
      const timestamp = (request.body as { timestamp: number }).timestamp;
      progress = Math.max(progress, Math.min(timestamp, progress + 10));
      return {
        body: {
          progress: { WATCH_VIDEO: { value: progress } },
          completed_at: progress >= TARGET ? '2026-12-07T00:00:00Z' : null
        }
      };
    }
  };

  const state = stateFor(quest);
  await runQuest(state, storesFor(server, quest), deps, createTestConfig());

  assert.equal(state.completed, true);
  assert.ok(server.requests < 90, `expected the speed to recover, got ${server.requests} requests`);
});

test('a 429 never retries sooner than the server asked', () => {
  const limited = backoffDelay({ status: 429, body: { retry_after: 30 } }, 1);
  assert.ok(limited >= 30000, `retry_after 30s must be honoured, got ${limited}`);

  const plain = backoffDelay({ status: 500 }, 1);
  assert.ok(plain >= 1000 && plain <= 2000, `exponential floor with jitter, got ${plain}`);

  const later = backoffDelay({ status: 500 }, 4);
  assert.ok(later > plain, 'each further attempt waits longer');
  assert.ok(backoffDelay({ status: 500 }, 40) <= 120000, 'the cap holds');
});

test('jitter changes the wall clock but not the work', async () => {
  const neutral = await runVideo({ cap: 10, random: 0.5 });
  const fastest = await runVideo({ cap: 10, random: 0 });

  assert.ok(
    Math.abs(fastest.seconds - neutral.seconds) / neutral.seconds < 0.05,
    `wall clock must track real time (${fastest.seconds}s vs ${neutral.seconds}s)`
  );
  assert.ok(fastest.steps > neutral.steps, 'shorter ticks cost more requests for the same progress');
});

test('a server that only echoes the timestamp never justifies a higher probe', async () => {
  const clock: VirtualClock = { t: 0 };
  const deps = createTestDeps({ clock });
  const quest = videoQuest(TARGET);
  let requests = 0;

  const server = {
    async post(request: { url: string; body?: unknown }): Promise<unknown> {
      requests += 1;
      if (!request.url.endsWith('/video-progress')) {
        throw new Error(`unexpected request: ${request.url}`);
      }
      const timestamp = (request.body as { timestamp: number }).timestamp;
      return {
        body: {
          timestamp,
          completed_at: timestamp >= TARGET ? 'x' : null
        }
      };
    }
  };

  const state = stateFor(quest);
  await runQuest(state, storesFor(server, quest), deps, createTestConfig());

  assert.equal(state.completed, true);
  assert.equal(state.videoCap, 10, 'the ceiling must stay at the known-good value without real evidence');
});

test('heartbeat quests finish on server time and close with a terminal beat', async () => {
  const clock: VirtualClock = { t: 0 };
  const deps = createTestDeps({ clock });
  const quest = heartbeatQuest(900);
  const server = heartbeatServer({ target: 900, clock });
  const state = stateFor(quest);

  await runQuest(state, storesFor(server, quest), deps, createTestConfig());

  assert.equal(state.completed, true);
  assert.equal(server.terminals, 1, 'exactly one terminal heartbeat');
  assert.equal(clock.t / 1000, 900, '900s of quest takes 900s of wall clock');
  assert.ok(
    server.requests >= 30 && server.requests <= 50,
    `expected one beat every 20-30s, got ${server.requests}`
  );
});

test('config v1 stream quests report progress under stream_progress_seconds', async () => {
  const clock: VirtualClock = { t: 0 };
  const deps = createTestDeps({ clock });
  const quest = heartbeatQuest(300);
  const server = heartbeatServer({ target: 300, clock, legacyField: true });
  const state = stateFor(quest);

  await runQuest(state, storesFor(server, quest), deps, createTestConfig());

  assert.equal(state.completed, true, 'legacy progress field must be read');
});

test('a stream key carries the owner snowflake, not a literal 1', async () => {
  const { resolveStreamKey } = await import('../src/page/quests/heartbeat.ts');
  const state = stateFor(heartbeatQuest(10));
  const stores = storesFor(
    { async post() { return {}; } },
    heartbeatQuest(10)
  );

  const dmKey = resolveStreamKey(
    state,
    {
      ...stores,
      UserStore: { getCurrentUser: () => ({ id: '123456789012345678' }) },
      ChannelStore: { getSortedPrivateChannels: () => [{ id: '987654321098765432' }] },
      GuildChannelStore: { getAllGuilds: () => ({}) }
    }
  );
  assert.equal(dmKey, 'call:987654321098765432:123456789012345678');

  const guildKey = resolveStreamKey(
    state,
    {
      ...stores,
      UserStore: { getCurrentUser: () => ({ id: '123456789012345678' }) },
      ChannelStore: { getSortedPrivateChannels: () => [] },
      GuildChannelStore: {
        getAllGuilds: () => ({
          g1: { id: '111', VOCAL: [{ channel: { id: '222', guild_id: '111' } }] }
        })
      }
    }
  );
  assert.equal(guildKey, 'guild:111:222:123456789012345678');
});
