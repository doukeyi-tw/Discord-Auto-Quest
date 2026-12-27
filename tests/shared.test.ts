import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

import {
  DESKTOP_APP_VERSION,
  DESKTOP_BRANDS,
  DESKTOP_PROFILE,
  DESKTOP_UA,
  createDesktopUserAgentData
} from '../src/shared/desktop-profile.ts';
import {
  DISCORD_HOSTS,
  DISCORD_MATCH_PATTERNS,
  isDiscordHost,
  isDiscordUrl,
  isQuestHomeUrl
} from '../src/shared/discord-hosts.ts';
import {
  CLIENT_HINT_HEADERS,
  createClientHintRules,
  createUaRules
} from '../src/shared/dnr-rules.ts';
import {
  normalizeQuest,
  normalizeQuestAccessState,
  normalizeQuestList
} from '../src/shared/normalize.ts';
import {
  PAGE_MESSAGE_PREFIX,
  parseEngineToPanelMessage,
  parsePanelToEngineMessage,
  type QuestRow
} from '../src/shared/protocol.ts';
import {
  isBadgeState,
  isRuntimeResponse,
  parsePanelControlMessage,
  parseRuntimeRequest
} from '../src/shared/runtime-messages.ts';
import {
  DEFAULT_SETTINGS,
  SETTINGS_LIMITS,
  normalizeSettings
} from '../src/shared/settings.ts';
import { createEngineConfig } from '../src/page/quests/config.ts';

const here = dirname(fileURLToPath(import.meta.url));
const projectRoot = join(here, '..');

function collectTypeScriptFiles(directory: string): string[] {
  const files: string[] = [];

  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const fullPath = join(directory, entry.name);
    if (entry.isDirectory()) {
      files.push(...collectTypeScriptFiles(fullPath));
      continue;
    }
    if (entry.isFile() && entry.name.endsWith('.ts')) files.push(fullPath);
  }

  return files;
}

function sampleRow(overrides: Partial<QuestRow> = {}): QuestRow {
  return {
    id: 'quest-1',
    name: 'Sample Quest',
    progress: 10,
    target: 100,
    completed: false,
    failed: false,
    ineligible: false,
    claimed: false,
    eta: null,
    ...overrides
  };
}

test('desktop profile derives UA and userAgentData from one source', async () => {
  assert.match(DESKTOP_UA, new RegExp(`discord/${DESKTOP_PROFILE.discordVersion}`));
  assert.match(DESKTOP_UA, new RegExp(`Chrome/${DESKTOP_PROFILE.chromiumFullVersion}`));
  assert.match(DESKTOP_UA, new RegExp(`Electron/${DESKTOP_PROFILE.electronVersion}`));
  assert.equal(DESKTOP_APP_VERSION, DESKTOP_UA.slice('Mozilla/'.length));

  const chromiumBrand = DESKTOP_BRANDS.find((brand) => brand.brand === 'Chromium');
  assert.equal(chromiumBrand?.version, DESKTOP_PROFILE.chromiumMajor);

  const userAgentData = createDesktopUserAgentData();
  assert.equal(userAgentData.platform, DESKTOP_PROFILE.platformName);
  assert.equal(userAgentData.mobile, false);

  const highEntropy = await userAgentData.getHighEntropyValues(['uaFullVersion']);
  assert.equal(highEntropy.uaFullVersion, DESKTOP_PROFILE.chromiumFullVersion);
  assert.equal(highEntropy.architecture, DESKTOP_PROFILE.architecture);
  assert.equal(highEntropy.bitness, DESKTOP_PROFILE.bitness);
  assert.equal(highEntropy.platformVersion, DESKTOP_PROFILE.platformVersion);
  assert.equal(
    highEntropy.fullVersionList.find((brand) => brand.brand === 'Chromium')?.version,
    DESKTOP_PROFILE.chromiumFullVersion
  );
  assert.deepEqual(userAgentData.toJSON(), {
    brands: userAgentData.brands,
    mobile: false,
    platform: DESKTOP_PROFILE.platformName
  });
});

test('UA literals exist only in the shared desktop profile', () => {
  const srcDirectory = join(projectRoot, 'src');
  const allowed = 'shared/desktop-profile.ts';
  const offenders = collectTypeScriptFiles(srcDirectory)
    .map((file) => ({ file, path: relative(srcDirectory, file).replaceAll('\\', '/') }))
    .filter(({ path }) => path !== allowed)
    .filter(({ file }) => {
      const source = readFileSync(file, 'utf8');
      return (
        source.includes('Mozilla/5.0') ||
        /discord\/\d/.test(source) ||
        source.includes('Electron/')
      );
    })
    .map(({ path }) => path);

  assert.deepEqual(offenders, []);

  const manifest = readFileSync(join(projectRoot, 'manifest.json'), 'utf8');
  assert.equal(manifest.includes('Mozilla/5.0'), false);
  assert.equal(manifest.includes('1.0.9208'), false);
  assert.equal(manifest.includes('134.0.6998.205'), false);
  assert.equal(manifest.includes('35.7.5'), false);
});

test('DNR rules are generated from the desktop profile and Discord hosts', () => {
  const [uaRule] = createUaRules();
  assert.ok(uaRule);
  assert.equal(uaRule.action.type, 'modifyHeaders');
  assert.deepEqual(uaRule.action.requestHeaders, [
    { header: 'User-Agent', operation: 'set', value: DESKTOP_UA }
  ]);
  assert.deepEqual(uaRule.condition.requestDomains, [...DISCORD_HOSTS]);
  assert.equal(uaRule.condition.resourceTypes.includes('main_frame'), true);
  assert.equal(uaRule.condition.resourceTypes.includes('xmlhttprequest'), true);
  assert.equal(uaRule.condition.resourceTypes.includes('websocket'), true);
  assert.equal('domains' in uaRule.condition, false);

  const [clientHintRule] = createClientHintRules();
  assert.ok(clientHintRule);
  assert.deepEqual(
    clientHintRule.action.requestHeaders.map((item) => item.header),
    [...CLIENT_HINT_HEADERS]
  );
  assert.equal(
    clientHintRule.action.requestHeaders.every((item) => item.operation === 'remove'),
    true
  );
  assert.equal(
    clientHintRule.action.requestHeaders.some((item) => 'value' in item),
    false
  );
});

test('Discord host helpers enforce https and the three allowed hosts', () => {
  assert.equal(isDiscordHost('discord.com'), true);
  assert.equal(isDiscordHost('canary.discord.com'), true);
  assert.equal(isDiscordHost('ptb.discord.com'), true);
  assert.equal(isDiscordHost('discord.com.evil.test'), false);
  assert.equal(isDiscordUrl('https://discord.com/quest-home'), true);
  assert.equal(isDiscordUrl('http://discord.com/quest-home'), false);
  assert.equal(isDiscordUrl('https://example.com/quest-home'), false);
  assert.equal(isQuestHomeUrl('https://discord.com/quest-home?tab=all'), true);
  assert.equal(isQuestHomeUrl('https://discord.com/channels/@me'), false);
  assert.deepEqual(
    [...DISCORD_MATCH_PATTERNS],
    DISCORD_HOSTS.map((host) => `https://${host}/*`)
  );
});

test('normalizeQuest accepts snake_case, camelCase, Map progress, and taskConfigV2', () => {
  const raw = {
    quest: {
      id: '123_abc',
      traffic_metadata_sealed: 'sealed-token',
      config: {
        expires_at: '2027-01-01T00:00:00.000Z',
        messages: { quest_name: 'Test Quest' },
        application: { id: 'app-1', name: 'App' },
        join_operator: 'or',
        task_config_v2: {
          tasks: new Map([
            [
              'WATCH_VIDEO',
              {
                type: 'WATCH_VIDEO',
                target: 600,
                applications: [{ id: 'app-1', name: 'App' }]
              }
            ],
            ['PLAY_ON_DESKTOP', { type: 'PLAY_ON_DESKTOP', target: 900 }]
          ])
        },
        task_config: {
          tasks: { STREAM_ON_DESKTOP: { type: 'STREAM_ON_DESKTOP', target: 1 } }
        },
        rewards_config: { rewards_expire_at: '2027-01-08T00:00:00.000Z' }
      },
      quest_user_status: {
        enrolled_at: '2026-12-25T00:00:00.000Z',
        progress: new Map<string, unknown>([
          ['WATCH_VIDEO', { value: 120 }],
          ['PLAY_ON_DESKTOP', 45]
        ]),
        stream_progress_seconds: 77
      }
    }
  };

  const quest = normalizeQuest(raw);
  assert.ok(quest);
  assert.equal(quest.id, '123_abc');
  assert.equal(quest.trafficMetadataSealed, 'sealed-token');
  assert.equal(quest.config.questName, 'Test Quest');
  assert.equal(quest.config.joinOperator, 'or');
  assert.equal(quest.config.expiresAt, '2027-01-01T00:00:00.000Z');
  assert.equal(quest.config.rewardsExpireAt, '2027-01-08T00:00:00.000Z');
  assert.equal(quest.config.application?.id, 'app-1');
  assert.equal(quest.config.tasks.length, 2);
  assert.equal(quest.config.tasks[0]?.key, 'WATCH_VIDEO');
  assert.equal(quest.config.tasks[0]?.applications[0]?.id, 'app-1');
  assert.equal(quest.userStatus.enrolledAt, '2026-12-25T00:00:00.000Z');
  assert.equal(quest.userStatus.progress.WATCH_VIDEO, 120);
  assert.equal(quest.userStatus.progress.PLAY_ON_DESKTOP, 45);
  assert.equal(quest.userStatus.streamProgressSeconds, 77);

  const camel = normalizeQuest({
    id: 'camel-1',
    config: {
      messages: { questName: 'Camel Quest' },
      taskConfig: {
        tasks: { WATCH_VIDEO: { target: 10 } }
      }
    },
    userStatus: {
      completedAt: '2026-12-24T00:00:00.000Z',
      claimedAt: '2026-12-25T00:00:00.000Z',
      progress: { WATCH_VIDEO: { value: 10 } }
    }
  });
  assert.ok(camel);
  assert.equal(camel.config.questName, 'Camel Quest');
  assert.equal(camel.config.tasks[0]?.type, 'WATCH_VIDEO');
  assert.equal(camel.userStatus.completedAt, '2026-12-24T00:00:00.000Z');
  assert.equal(camel.userStatus.claimedAt, '2026-12-25T00:00:00.000Z');
  assert.equal(camel.userStatus.progress.WATCH_VIDEO, 10);

  const fallback = normalizeQuest({
    id: 'fallback-1',
    config: {
      task_config_v2: { tasks: {} },
      task_config: { tasks: { STREAM_ON_DESKTOP: { type: 'STREAM_ON_DESKTOP', target: 1 } } }
    }
  });
  assert.ok(fallback);
  assert.equal(fallback.config.tasks[0]?.type, 'STREAM_ON_DESKTOP');
  assert.equal(normalizeQuest({ id: 'bad id!' }), null);
  assert.equal(normalizeQuest(null), null);
});

test('normalizeQuestList accepts Map, array, object, and wrapped responses', () => {
  const a = { id: 'a', config: { messages: { questName: 'A' } } };
  const b = { id: 'b', config: { messages: { questName: 'B' } } };

  assert.deepEqual(
    normalizeQuestList(new Map([['a', a], ['b', b]])).map((quest) => quest.id),
    ['a', 'b']
  );
  assert.deepEqual(normalizeQuestList([a, b]).map((quest) => quest.id), ['a', 'b']);
  assert.deepEqual(normalizeQuestList({ a, b }).map((quest) => quest.id), ['a', 'b']);
  assert.deepEqual(
    normalizeQuestList({ quests: [a, a, b, { id: 'invalid!' }] }).map((quest) => quest.id),
    ['a', 'b']
  );
  assert.deepEqual(normalizeQuestList(null), []);
});

test('normalizeQuestAccessState handles camelCase, snake_case, and excluded quests', () => {
  const state = normalizeQuestAccessState({
    is_quest_access_suspended: true,
    quest_access_suspended_until: '2026-12-31T00:00:00.000Z',
    quest_enrollment_blocked_until: new Date('2026-12-26T00:00:00.000Z'),
    excluded_quests: [{ id: 'a' }, 'b', { nope: true }]
  });
  assert.equal(state.isSuspended, true);
  assert.equal(state.suspendedUntil, '2026-12-31T00:00:00.000Z');
  assert.equal(state.enrollmentBlockedUntil, '2026-12-26T00:00:00.000Z');
  assert.deepEqual(state.excludedQuestIds, ['a', 'b']);

  const camel = normalizeQuestAccessState({
    isQuestAccessSuspended: false,
    questAccessSuspendedUntil: null,
    questEnrollmentBlockedUntil: null
  });
  assert.equal(camel.isSuspended, false);
  assert.equal(camel.suspendedUntil, null);
  assert.deepEqual(normalizeQuestAccessState(undefined).excludedQuestIds, []);
});

test('settings clamp input, default to 5 concurrent quests, and keep pacing fixed', () => {
  assert.deepEqual(normalizeSettings(null), DEFAULT_SETTINGS);
  assert.equal(DEFAULT_SETTINGS.concurrency, 5);
  assert.equal(SETTINGS_LIMITS.concurrency.max, 10);
  assert.equal(normalizeSettings({ concurrency: 0 }).concurrency, SETTINGS_LIMITS.concurrency.min);

  const clamped = normalizeSettings({
    autoStart: false,
    concurrency: 99,
    videoStepMs: 10,
    videoJitter: 2,
    heartbeatMs: 999999,
    heartbeatJitter: -1,
    logLevel: 'debug'
  });
  assert.equal(clamped.autoStart, false);
  assert.equal(clamped.concurrency, SETTINGS_LIMITS.concurrency.max);
  assert.equal(clamped.videoStepMs, SETTINGS_LIMITS.videoStepMs.min);
  assert.equal(clamped.logLevel, DEFAULT_SETTINGS.logLevel);
  assert.equal(clamped.autoEnroll, DEFAULT_SETTINGS.autoEnroll);
  assert.equal(Object.hasOwn(clamped, 'videoJitter'), false);
  assert.equal(Object.hasOwn(clamped, 'heartbeatMs'), false);
  assert.equal(Object.hasOwn(clamped, 'heartbeatJitter'), false);

  const engine = createEngineConfig(clamped);
  assert.equal(engine.videoJitter, 0.15);
  assert.equal(engine.heartbeatMs, 20000);
  assert.equal(engine.heartbeatJitter, 0.5);
});

test('page protocol accepts valid engine and panel messages and rejects malformed data', () => {
  const row = sampleRow();
  const list = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_LIST',
    data: [row]
  });
  assert.ok(list);
  assert.equal(list.type, 'QUEST_LIST');
  if (list.type === 'QUEST_LIST') assert.deepEqual(list.data, [row]);

  const update = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_UPDATE',
    data: sampleRow({ reason: 'locked', regionLocked: true, enrolling: true })
  });
  assert.ok(update);
  assert.equal(update.type, 'QUEST_UPDATE');

  const claimStatus = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_CLAIM_STATUS',
    data: { questId: 'quest-1', found: true, claimed: true }
  });
  assert.ok(claimStatus);
  assert.equal(claimStatus.type, 'QUEST_CLAIM_STATUS');
  assert.equal(
    parseEngineToPanelMessage({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_CLAIM_STATUS',
      data: { questId: '', found: true, claimed: true }
    }),
    null
  );

  const idle = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_IDLE',
    data: { nextScanAt: 1000, failures: 1, ran: 2 }
  });
  assert.ok(idle);
  assert.equal(idle.type, 'QUEST_IDLE');

  const done = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_DONE',
    data: { status: 'ALL_COMPLETED' }
  });
  assert.ok(done);
  assert.equal(done.type, 'QUEST_DONE');

  const failedQuests = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_ERROR',
    data: { status: 'QUESTS_FAILED', count: 2 }
  });
  assert.ok(failedQuests);
  assert.equal(failedQuests.type, 'QUEST_ERROR');

  const failed = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_ERROR',
    data: { status: 'FAILED', message: 'boom' }
  });
  assert.ok(failed);

  const suspended = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_ERROR',
    data: { status: 'SUSPENDED', message: 'until tomorrow' }
  });
  assert.ok(suspended);

  assert.deepEqual(
    parseEngineToPanelMessage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_STARTED', data: null }),
    { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_STARTED', data: null }
  );
  assert.deepEqual(
    parseEngineToPanelMessage({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_PHASE',
      data: { phase: 'scanning' }
    }),
    { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_PHASE', data: { phase: 'scanning' } }
  );
  assert.equal(
    parseEngineToPanelMessage({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_PHASE',
      data: { phase: 'sleeping' }
    }),
    null
  );
  const limited = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_ERROR',
    data: { status: 'RATE_LIMITED', message: 'slow down', until: 1234, retries: 3 }
  });
  assert.ok(limited);
  if (limited.type === 'QUEST_ERROR' && limited.data.status === 'RATE_LIMITED') {
    assert.equal(limited.data.until, 1234);
    assert.equal(limited.data.retries, 3);
  }
  const circuit = parseEngineToPanelMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_ERROR',
    data: { status: 'CIRCUIT_OPEN', message: 'expired', code: 'E_AUTH_FAILED' }
  });
  assert.ok(circuit);
  if (circuit.type === 'QUEST_ERROR' && circuit.data.status === 'CIRCUIT_OPEN') {
    assert.equal(circuit.data.code, 'E_AUTH_FAILED');
  }
  assert.equal(
    parseEngineToPanelMessage({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_ERROR',
      data: { status: 'CIRCUIT_OPEN', message: 'expired', code: 'E_BOGUS' }
    }),
    null
  );

  assert.equal(
    parseEngineToPanelMessage({ prefix: 'OTHER', type: 'QUEST_LIST', data: [] }),
    null
  );
  assert.equal(
    parseEngineToPanelMessage({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_LIST',
      data: [{ ...row, progress: '10' }]
    }),
    null
  );
  assert.equal(
    parseEngineToPanelMessage({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_DONE',
      data: { status: 'UNKNOWN' }
    }),
    null
  );

  const start = parsePanelToEngineMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_START',
    data: { settings: { concurrency: 99 } }
  });
  assert.ok(start);
  assert.equal(start.type, 'QUEST_START');
  if (start.type === 'QUEST_START') {
    assert.equal(start.data.settings.concurrency, SETTINGS_LIMITS.concurrency.max);
  }

  const cancel = parsePanelToEngineMessage({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_CANCEL'
  });
  assert.ok(cancel);
  assert.equal(cancel.type, 'QUEST_CANCEL');
  assert.equal(
    parsePanelToEngineMessage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_START', data: {} }),
    null
  );
});

test('runtime message contracts validate actions, badge states, and panel controls', () => {
  assert.equal(parseRuntimeRequest({ action: 'executeQuestCode' })?.action, 'executeQuestCode');
  assert.deepEqual(parseRuntimeRequest({ action: 'status', state: 'running' }), {
    action: 'status',
    state: 'running'
  });
  assert.equal(parseRuntimeRequest({ action: 'status', state: 'unknown' }), null);
  assert.equal(parseRuntimeRequest({ action: 'other' }), null);
  assert.deepEqual(parseRuntimeRequest({ action: 'verifyClaim', questId: 'quest-1' }), {
    action: 'verifyClaim',
    questId: 'quest-1'
  });
  assert.equal(parseRuntimeRequest({ action: 'verifyClaim', questId: '' }), null);
  assert.deepEqual(parseRuntimeRequest({ action: 'getSafetyState' }), { action: 'getSafetyState' });
  assert.deepEqual(parseRuntimeRequest({ action: 'ackManualStart' }), { action: 'ackManualStart' });
  assert.deepEqual(parseRuntimeRequest({ action: 'forceReset' }), { action: 'forceReset' });
  assert.deepEqual(
    parseRuntimeRequest({ action: 'reportRateLimit', until: 5000, retries: 2, message: '429' }),
    { action: 'reportRateLimit', until: 5000, retries: 2, message: '429' }
  );
  assert.equal(
    parseRuntimeRequest({ action: 'reportRateLimit', until: 'soon', retries: 2, message: '429' }),
    null
  );
  assert.deepEqual(
    parseRuntimeRequest({ action: 'tripBreaker', code: 'E_FORBIDDEN', message: '403' }),
    { action: 'tripBreaker', code: 'E_FORBIDDEN', message: '403' }
  );
  assert.equal(parseRuntimeRequest({ action: 'tripBreaker', code: 'E_BOGUS', message: 'x' }), null);
  assert.equal(isBadgeState('idle'), true);
  assert.equal(isBadgeState('sleeping'), false);

  assert.deepEqual(parsePanelControlMessage({ type: 'PANEL_PING' }), { type: 'PANEL_PING' });
  assert.deepEqual(parsePanelControlMessage({ type: 'ROUTE_CHANGED', onQuestPage: true }), {
    type: 'ROUTE_CHANGED',
    onQuestPage: true
  });
  assert.equal(parsePanelControlMessage({ type: 'ROUTE_CHANGED', onQuestPage: 'yes' }), null);
  assert.deepEqual(parsePanelControlMessage({ type: 'FORCE_RESET' }), { type: 'FORCE_RESET' });
  assert.deepEqual(
    parsePanelControlMessage({
      type: 'SAFETY_STATE',
      state: {
        breaker: null,
        cooldownUntil: 5000,
        blockAutoStart: true,
        epoch: 2
      }
    }),
    {
      type: 'SAFETY_STATE',
      state: { breaker: null, cooldownUntil: 5000, blockAutoStart: true, epoch: 2 }
    }
  );
  assert.equal(parsePanelControlMessage({ type: 'UNKNOWN' }), null);

  assert.equal(isRuntimeResponse({ success: true }), true);
  assert.equal(isRuntimeResponse({ success: false, error: 'nope' }), true);
  assert.equal(isRuntimeResponse({ success: false }), false);
});
