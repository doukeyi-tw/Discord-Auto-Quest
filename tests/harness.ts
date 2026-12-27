import type { EngineToPanelMessage } from '../src/shared/protocol.ts';
import { isRecord } from '../src/shared/guard.ts';
import { normalizeQuest, normalizeQuestList } from '../src/shared/normalize.ts';
import { normalizeSettings, type Settings } from '../src/shared/settings.ts';
import { RateLimitGate } from '../src/page/quests/backoff.ts';
import {
  createEngineConfig,
  type EngineConfig
} from '../src/page/quests/config.ts';
import { CancelledError } from '../src/page/quests/errors.ts';
import { HeartbeatGate } from '../src/page/quests/heartbeat.ts';
import { initializeQuestState } from '../src/page/quests/state.ts';
import type {
  ApiClientLike,
  EngineDeps,
  Stores
} from '../src/page/quests/types.ts';
import type { NormalizedQuest } from '../src/shared/quest-types.ts';

export interface VirtualClock {
  t: number;
}

export interface TestDeps extends EngineDeps {
  messages: EngineToPanelMessage[];
  logs: string[];
  warnings: string[];
  errors: string[];
}

export interface DepsOptions {
  random?: number;
  isCancelled?: () => boolean;
  clock?: VirtualClock;
}

function formatArgs(args: unknown[]): string {
  return args
    .map((arg) => (arg instanceof Error ? arg.message : String(arg)))
    .join(' ');
}

export function createTestDeps(options: DepsOptions = {}): TestDeps {
  const clock = options.clock ?? { t: 0 };
  const random = options.random ?? 0.5;
  const isCancelled = options.isCancelled ?? (() => false);
  let runError: Error | null = null;
  const cancelled = () => runError !== null || isCancelled();
  const messages: EngineToPanelMessage[] = [];
  const logs: string[] = [];
  const warnings: string[] = [];
  const errors: string[] = [];
  const sleep = async (ms: number) => {
    clock.t += ms;
  };

  return {
    now: () => clock.t,
    random: () => random,
    sleep,
    emit: (message) => {
      messages.push(message);
    },
    log: (...args: unknown[]) => {
      logs.push(formatArgs(args));
    },
    warn: (...args: unknown[]) => {
      warnings.push(formatArgs(args));
    },
    error: (...args: unknown[]) => {
      errors.push(formatArgs(args));
    },
    isCancelled: cancelled,
    throwIfCancelled: () => {
      if (cancelled()) throw new CancelledError();
    },
    tripRun: (error: Error) => {
      if (!runError) runError = error;
    },
    getRunError: () => runError,
    rateLimitGate: new RateLimitGate({
      now: () => clock.t,
      random: () => random,
      sleep
    }),
    heartbeatGate: new HeartbeatGate({
      now: () => clock.t,
      sleep
    }),
    messages,
    logs,
    warnings,
    errors
  };
}

export function createTestConfig(overrides: Partial<EngineConfig> = {}): EngineConfig {
  const settings: Settings = normalizeSettings(undefined);
  return { ...createEngineConfig(settings), ...overrides };
}

export function videoQuest(target: number, start = 0): unknown {
  return {
    id: 'quest-video',
    config: {
      messages: { questName: 'Video Quest' },
      taskConfig: { tasks: { WATCH_VIDEO: { target } } }
    },
    userStatus: { progress: { WATCH_VIDEO: { value: start } } }
  };
}

export function heartbeatQuest(target: number, taskType = 'STREAM_ON_DESKTOP'): unknown {
  return {
    id: 'quest-heartbeat',
    config: {
      messages: { questName: 'Heartbeat Quest' },
      taskConfig: { tasks: { [taskType]: { target } } }
    },
    userStatus: { progress: {} }
  };
}

export function stateFor(rawQuest: unknown): ReturnType<typeof initializeQuestState> {
  const quest = normalizeQuest(rawQuest);
  if (!quest) throw new Error('Test quest did not normalize');
  return initializeQuestState(quest);
}

export function storesFor(api: ApiClientLike, rawQuest: unknown): Stores {
  return {
    api,
    QuestsStore: { getQuest: () => rawQuest },
    UserStore: { getCurrentUser: () => ({ id: '42' }) },
    ChannelStore: { getSortedPrivateChannels: () => [{ id: 'dm-channel' }] },
    GuildChannelStore: { getAllGuilds: () => ({}) }
  };
}

function timestampOf(body: unknown): number {
  return isRecord(body) && typeof body.timestamp === 'number' ? body.timestamp : 0;
}

export interface VideoServer extends ApiClientLike {
  requests: number;
}

export function videoServer(options: { target: number; cap: number }): VideoServer {
  let progress = 0;
  let completed = false;
  let requests = 0;

  return {
    get requests() {
      return requests;
    },
    async post(request: { url: string; body?: unknown }): Promise<unknown> {
      requests += 1;
      if (!request.url.endsWith('/video-progress')) {
        throw new Error(`unexpected request: ${request.url}`);
      }
      const timestamp = timestampOf(request.body);
      progress = Math.max(progress, Math.min(timestamp, progress + options.cap));
      if (progress >= options.target) completed = true;
      return {
        body: {
          progress: { WATCH_VIDEO: { value: progress } },
          completed_at: completed ? '2026-12-07T00:00:00Z' : null
        }
      };
    }
  };
}

export interface HeartbeatServer extends ApiClientLike {
  requests: number;
  terminals: number;
}

export function heartbeatServer(options: {
  target: number;
  clock: VirtualClock;
  legacyField?: boolean;
}): HeartbeatServer {
  let progress = 0;
  let requests = 0;
  let terminals = 0;

  return {
    get requests() {
      return requests;
    },
    get terminals() {
      return terminals;
    },
    async post(request: { url: string; body?: unknown }): Promise<unknown> {
      requests += 1;
      if (!request.url.endsWith('/heartbeat')) {
        throw new Error(`unexpected request: ${request.url}`);
      }
      if (isRecord(request.body) && request.body.terminal === true) {
        terminals += 1;
        return { body: {} };
      }
      progress = Math.min(options.target, Math.floor(options.clock.t / 1000));
      return {
        body: options.legacyField
          ? { stream_progress_seconds: progress }
          : { progress: { STREAM_ON_DESKTOP: { value: progress } } }
      };
    }
  };
}

export function normalizedQuests(raw: unknown): NormalizedQuest[] {
  return normalizeQuestList(raw);
}
