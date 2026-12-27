import { apiPost } from './api.ts';
import { isRefusal } from './backoff.ts';
import {
  MAX_CONFIRM_STEPS,
  REQUEST_TIMEOUT_MS,
  VIDEO_SPEED_CAP,
  VIDEO_SPEED_START,
} from './config.ts';
import type { EngineConfig } from './config.ts';
import { TerminalQuestError } from './errors.ts';
import { circuitBreakerFrom } from './safety.ts';
import {
  emitQuestUpdate,
  hasCompletedAt,
  hasTrustedProgress,
  readServerProgress
} from './state.ts';
import type { EngineDeps, QuestState, Stores } from './types.ts';

function nextVideoSpeed(
  state: QuestState,
  speed: number,
  config: EngineConfig
): number {
  const grown =
    speed + Math.max(config.videoSpeedStep, Math.ceil(speed * (config.videoSpeedGrowth - 1)));
  const atCeiling = speed >= state.videoCap;

  if (
    config.videoProbe &&
    !state.probeBlocked &&
    atCeiling &&
    state.videoCap < config.videoSpeedMax &&
    state.fullGrants >= config.videoProbeSteps
  ) {
    state.videoCap = Math.min(config.videoSpeedMax, state.videoCap + config.videoProbeStep);
    state.fullGrants = 0;
    return state.videoCap;
  }

  return Math.min(state.videoCap, grown);
}

export async function processVideoStep(
  state: QuestState,
  stores: Stores,
  deps: Pick<EngineDeps, 'now' | 'emit' | 'warn' | 'rateLimitGate' | 'throwIfCancelled'>,
  config: EngineConfig
): Promise<void> {
  const { quest, task, secondsNeeded } = state;
  const speed = state.videoSpeed || VIDEO_SPEED_START;
  const now = deps.now();
  const elapsed = state.lastStepAt
    ? Math.min(1.5, Math.max(0.5, (now - state.lastStepAt) / 1000))
    : config.videoStepMs / 1000;
  state.lastStepAt = now;

  const nextTime = Math.min(secondsNeeded, state.currentProgress + speed * elapsed);
  let response: unknown;

  try {
    response = await apiPost(
      stores.api,
      {
        url: `/quests/${quest.id}/video-progress`,
        body: { timestamp: nextTime }
      },
      REQUEST_TIMEOUT_MS
    );
  } catch (error) {
    if (circuitBreakerFrom(error)) throw error;
    if (isRefusal(error)) {
      state.videoCap =
        state.videoCap > VIDEO_SPEED_CAP
          ? VIDEO_SPEED_CAP
          : Math.max(1, Math.floor(speed / 2));
      state.videoSpeed = Math.min(speed, state.videoCap);
      state.probeBlocked = true;
    }
    throw error;
  }

  const previous = state.currentProgress;
  const reported = readServerProgress(response, task, quest);
  const trusted = hasTrustedProgress(response, task);
  const asked = nextTime - previous;
  const granted = reported === null ? asked : Math.max(0, reported - previous);

  if (reported !== null && granted < asked - 1) {
    state.videoCap = Math.max(1, Math.floor(granted) || 1);
    state.videoSpeed = Math.min(speed, state.videoCap);
    state.probeBlocked = true;
    state.fullGrants = 0;
  } else {
    state.fullGrants = trusted ? state.fullGrants + 1 : 0;
    state.videoSpeed = nextVideoSpeed(state, speed, config);
  }

  state.currentProgress = reported ?? nextTime;
  state.stalled = state.currentProgress > previous ? 0 : state.stalled + 1;

  if (hasCompletedAt(response)) {
    state.completed = true;
    emitQuestUpdate(state, deps, { completed: true });
    return;
  }

  if (state.currentProgress >= secondsNeeded) {
    await deps.rateLimitGate.wait();
    deps.throwIfCancelled();
    const final = await apiPost(
      stores.api,
      {
        url: `/quests/${quest.id}/video-progress`,
        body: { timestamp: secondsNeeded }
      },
      REQUEST_TIMEOUT_MS
    );

    if (hasCompletedAt(final)) {
      state.completed = true;
      emitQuestUpdate(state, deps, { completed: true });
      return;
    }

    state.awaitingConfirmation += 1;
    if (state.awaitingConfirmation >= MAX_CONFIRM_STEPS) {
      throw new TerminalQuestError(
        `"${state.questName}" reached ${secondsNeeded}s but Discord never confirmed completion`
      );
    }
  }

  emitQuestUpdate(state, deps);
}
