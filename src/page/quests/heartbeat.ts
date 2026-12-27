import { apiPost } from './api.ts';
import { HEARTBEAT_MIN_SPACING_MS, REQUEST_TIMEOUT_MS } from './config.ts';
import { describeError, isRateLimit } from './backoff.ts';
import { CircuitBreakerError, RateLimitPauseError } from './errors.ts';
import { circuitBreakerFrom } from './safety.ts';
import { emitQuestUpdate, hasCompletedAt, readServerProgress } from './state.ts';
import type { EngineDeps, QuestState, Stores } from './types.ts';

interface HeartbeatClock {
  now(): number;
  sleep(ms: number): Promise<void>;
}

export class HeartbeatGate {
  private readonly tails = new Map<string, Promise<void>>();
  private readonly lastSentAt = new Map<string, number>();
  private readonly clock: HeartbeatClock;
  private readonly minGapMs: number;

  constructor(clock: HeartbeatClock, minGapMs: number = HEARTBEAT_MIN_SPACING_MS) {
    this.clock = clock;
    this.minGapMs = minGapMs;
  }

  async run<T>(
    key: string,
    task: () => Promise<T>,
    minGapMs: number = this.minGapMs
  ): Promise<T> {
    const previous = this.tails.get(key) ?? Promise.resolve();
    let release!: () => void;
    const current = new Promise<void>((resolve) => {
      release = resolve;
    });
    this.tails.set(key, current);
    await previous;

    try {
      const last = this.lastSentAt.get(key);
      if (last !== undefined) {
        const wait = last + minGapMs - this.clock.now();
        if (wait > 0) await this.clock.sleep(wait);
      }
      this.lastSentAt.set(key, this.clock.now());
      return await task();
    } finally {
      release();
      if (this.tails.get(key) === current) this.tails.delete(key);
    }
  }
}

export function resolveStreamKey(
  state: QuestState,
  stores: Stores,
  deps?: Pick<EngineDeps, 'warn'>
): string {
  let ownerId: string | null = null;

  try {
    const currentUserId = stores.UserStore?.getCurrentUser?.()?.id;
    ownerId = typeof currentUserId === 'string' && currentUserId.length > 0 ? currentUserId : null;
  } catch (error) {
    deps?.warn('Could not read the current user for the stream key:', error);
    ownerId = null;
  }
  if (!ownerId) {
    throw new Error('Could not resolve the current user for the stream key');
  }

  let dm: string | undefined;
  try {
    dm = stores.ChannelStore?.getSortedPrivateChannels?.()?.[0]?.id;
  } catch (error) {
    deps?.warn('Could not read private channels for the stream key:', error);
  }
  if (dm) return `call:${dm}:${ownerId}`;

  try {
    const guilds = stores.GuildChannelStore?.getAllGuilds?.() ?? {};
    for (const guild of Object.values(guilds)) {
      const voice = guild?.VOCAL?.[0]?.channel;
      const guildId = voice?.guild_id ?? guild?.id;
      if (voice?.id && guildId) return `guild:${guildId}:${voice.id}:${ownerId}`;
    }
  } catch (error) {
    deps?.warn('Could not read guild channels for the stream key:', error);
  }

  return `call:${dm ?? state.quest.id}:${ownerId}`;
}

function applicationIdOf(state: QuestState): string | null {
  return state.task.applications[0]?.id ?? state.quest.config.application?.id ?? null;
}

function heartbeatBody(
  state: QuestState,
  stores: Stores,
  deps: Pick<EngineDeps, 'warn'> | undefined,
  terminal: boolean
): { stream_key: string; application_id?: string; terminal: boolean } {
  const body: { stream_key: string; application_id?: string; terminal: boolean } = {
    stream_key: resolveStreamKey(state, stores, deps),
    terminal
  };
  const applicationId = applicationIdOf(state);
  if (applicationId) body.application_id = applicationId;
  return body;
}

async function postHeartbeat(
  state: QuestState,
  stores: Stores,
  deps: Pick<EngineDeps, 'heartbeatGate' | 'warn' | 'rateLimitGate' | 'throwIfCancelled'>,
  terminal: boolean
): Promise<unknown> {
  const body = heartbeatBody(state, stores, deps, terminal);
  const key = body.stream_key || state.quest.id;
  return deps.heartbeatGate.run(
    key,
    async () => {
      await deps.rateLimitGate.wait();
      deps.throwIfCancelled();
      return apiPost(
        stores.api,
        {
          url: `/quests/${state.quest.id}/heartbeat`,
          body
        },
        REQUEST_TIMEOUT_MS
      );
    },
    terminal ? 0 : undefined
  );
}

export async function processHeartbeatStep(
  state: QuestState,
  stores: Stores,
  deps: Pick<
    EngineDeps,
    'emit' | 'warn' | 'heartbeatGate' | 'now' | 'rateLimitGate' | 'throwIfCancelled'
  >
): Promise<void> {
  const response = await postHeartbeat(state, stores, deps, false);
  const reported = readServerProgress(response, state.task, state.quest);
  const serverProgress = reported ?? state.currentProgress;
  state.stalled = serverProgress > state.currentProgress ? 0 : state.stalled + 1;
  state.currentProgress = serverProgress;

  if (hasCompletedAt(response) || state.currentProgress >= state.secondsNeeded) {
    await postHeartbeat(state, stores, deps, true);
    state.completed = true;
    emitQuestUpdate(state, deps, { completed: true });
    return;
  }

  emitQuestUpdate(state, deps);
}

export async function endHeartbeat(
  state: QuestState,
  stores: Stores,
  deps: Pick<EngineDeps, 'warn' | 'heartbeatGate' | 'rateLimitGate' | 'throwIfCancelled'>
): Promise<void> {
  try {
    await postHeartbeat(state, stores, deps, true);
  } catch (error) {
    const circuit = circuitBreakerFrom(error);
    if (circuit) throw circuit;
    if (isRateLimit(error)) {
      deps.rateLimitGate.note(error, deps.rateLimitGate.snapshot().retries + 1);
      const snapshot = deps.rateLimitGate.snapshot();
      throw new RateLimitPauseError(
        snapshot.until,
        snapshot.retries,
        `Rate limited closing the heartbeat: ${describeError(error)}`
      );
    }
    if (error instanceof CircuitBreakerError || error instanceof RateLimitPauseError) {
      throw error;
    }
    deps.warn(`Could not close the heartbeat for "${state.questName}":`, error);
  }
}
