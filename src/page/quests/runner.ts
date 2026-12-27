import { PAGE_MESSAGE_PREFIX, type QuestRow } from '../../shared/protocol.ts';
import type { NormalizedQuest } from '../../shared/quest-types.ts';
import type { Settings } from '../../shared/settings.ts';
import { getCurrentUserId, loadStoresWithWebpack, readQuests } from '../discord/stores.ts';
import { backoffDelay, describeError, errorMessage, isRateLimit, isRefusal } from './backoff.ts';
import {
  MAX_CONSECUTIVE_ERRORS,
  MAX_CONSECUTIVE_TIMEOUTS,
  MAX_RATE_LIMIT_RETRIES,
  MAX_STALLED_STEPS,
  RESCAN_MS,
  WORKER_STAGGER_MS,
  createEngineConfig
} from './config.ts';
import type { EngineConfig } from './config.ts';
import { enrollPending } from './enroll.ts';
import {
  CancelledError,
  CircuitBreakerError,
  DiagnosticError,
  QuestAccessSuspendedError,
  RateLimitPauseError,
  TerminalQuestError
} from './errors.ts';
import { endHeartbeat, processHeartbeatStep } from './heartbeat.ts';
import {
  bestProgressFor,
  emitQuestUpdate,
  findTask,
  initializeQuestState,
  isEnrolled,
  isLiveQuest,
  isVideoTaskType,
  orderStates,
  questNameOf,
  questRowPayload,
  questStateRow,
  syncProgressFromStore,
  taskTypesOf,
  targetOf,
  unsupportedReasonOf
} from './state.ts';
import type {
  BlockedEnrollment,
  EngineDeps,
  QuestState,
  RunResult,
  Stores
} from './types.ts';
import { processVideoStep } from './video.ts';
import { circuitBreakerFrom, isTimeoutError } from './safety.ts';

interface RunContext {
  stores: Stores | null;
  userId: string | null;
}

function emitList(rows: QuestRow[], deps: Pick<EngineDeps, 'emit'>): void {
  deps.emit({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_LIST', data: rows });
}

function skippedPayload(quest: NormalizedQuest, reason: string): QuestRow {
  return questRowPayload(quest, { skipped: true, reason });
}

function blockedPayload(entry: BlockedEnrollment): QuestRow {
  return questRowPayload(entry.quest, {
    ineligible: true,
    regionLocked: entry.regionLocked,
    reason: entry.reason
  });
}

function emitBlockedUpdate(entry: BlockedEnrollment, deps: Pick<EngineDeps, 'emit'>): void {
  deps.emit({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_UPDATE',
    data: blockedPayload(entry)
  });
}

function inactivePayload(quest: NormalizedQuest): QuestRow {
  const task = findTask(quest);
  const claimed = Boolean(quest.userStatus.claimedAt);
  const target = task?.target ?? targetOf(quest);
  const progress = task ? Math.min(target, Math.max(0, bestProgressFor(quest, task))) : target;
  const completed =
    claimed ||
    Boolean(quest.userStatus.completedAt) ||
    (task !== null && target > 0 && progress >= target);

  if (completed) {
    return questRowPayload(quest, {
      progress: target,
      target,
      completed: true,
      claimed
    });
  }
  if (!task) {
    return questRowPayload(quest, { skipped: true, reason: unsupportedReasonOf(quest) });
  }
  return questRowPayload(quest, {
    skipped: true,
    reason: 'expired'
  });
}

async function ensureStores(context: RunContext, deps: EngineDeps): Promise<Stores> {
  if (context.stores) {
    const currentUserId = getCurrentUserId(context.stores);
    if (!context.userId || !currentUserId || currentUserId === context.userId) {
      return context.stores;
    }
    context.stores = null;
    context.userId = currentUserId;
  }

  const stores = await loadStoresWithWebpack(deps);
  context.stores = stores;
  context.userId = getCurrentUserId(stores);
  return stores;
}

function handleStepError(
  state: QuestState,
  error: unknown,
  deps: Pick<EngineDeps, 'log' | 'warn' | 'random' | 'rateLimitGate'>
): number {
  const circuit = circuitBreakerFrom(error);
  if (circuit) throw circuit;
  state.errors += 1;
  const limited = isRateLimit(error);
  const detail = describeError(error);
  if (limited) {
    deps.rateLimitGate.note(error, deps.rateLimitGate.snapshot().retries + 1);
    const snapshot = deps.rateLimitGate.snapshot();
    if (snapshot.retries >= MAX_RATE_LIMIT_RETRIES) {
      throw new RateLimitPauseError(
        snapshot.until,
        snapshot.retries,
        `Rate limited after ${snapshot.retries} retries: ${detail}`
      );
    }
  } else if (isTimeoutError(error)) {
    const timeouts = deps.rateLimitGate.noteTimeout();
    if (timeouts >= MAX_CONSECUTIVE_TIMEOUTS) {
      throw new DiagnosticError(
        'E_NETWORK_TIMEOUT',
        `Network timeout streak reached ${timeouts}: ${detail}`
      );
    }
  }

  const delay = backoffDelay(error, state.errors, deps.random);
  const capped = state.errors >= MAX_CONSECUTIVE_ERRORS;
  const line = capped
    ? `"${state.questName}" step failed (${state.errors}/${MAX_CONSECUTIVE_ERRORS}, ${detail}), giving up`
    : `"${state.questName}" step failed (${state.errors}/${MAX_CONSECUTIVE_ERRORS}, ${detail}), ` +
      `retrying in ${Math.round(delay / 1000)}s`;

  if (limited || isRefusal(error)) deps.log(line);
  else deps.warn(line);

  if (capped) {
    throw new TerminalQuestError(
      `Gave up on "${state.questName}" after ${state.errors} consecutive API errors (last: ${detail})`
    );
  }

  return delay;
}

export async function runQuest(
  state: QuestState,
  stores: Stores,
  deps: EngineDeps,
  config: EngineConfig
): Promise<void> {
  const isVideo = isVideoTaskType(state.taskType);
  const stepDelay = isVideo ? config.videoStepMs : config.heartbeatMs;
  let suppressTerminal = false;
  state.startedAt = deps.now();
  state.startProgress = state.currentProgress;

  deps.log(
    `Starting "${state.questName}" (${state.taskType}) at ` +
      `${Math.floor(state.currentProgress)}/${state.secondsNeeded}s` +
      (isVideo ? ` [up to ${state.videoCap}x]` : '')
  );

  try {
    while (!state.completed) {
      deps.throwIfCancelled();
      await deps.rateLimitGate.wait();
      deps.throwIfCancelled();
      syncProgressFromStore(state, stores, deps);
      if (state.completed) break;

      let delay = stepDelay;
      try {
        if (isVideo) await processVideoStep(state, stores, deps, config);
        else await processHeartbeatStep(state, stores, deps);
        state.errors = 0;
        deps.rateLimitGate.markSuccess();
      } catch (error) {
        const circuit = circuitBreakerFrom(error);
        if (circuit) {
          suppressTerminal = true;
          throw circuit;
        }
        if (
          error instanceof CancelledError ||
          error instanceof TerminalQuestError ||
          error instanceof CircuitBreakerError ||
          error instanceof RateLimitPauseError ||
          error instanceof DiagnosticError
        ) {
          if (!(error instanceof TerminalQuestError) && !(error instanceof CancelledError)) {
            suppressTerminal = true;
          }
          throw error;
        }
        try {
          delay = handleStepError(state, error, deps);
        } catch (fatal) {
          suppressTerminal = true;
          throw fatal;
        }
      }

      if (state.stalled >= MAX_STALLED_STEPS) {
        throw new Error(
          `"${state.questName}" stopped making progress at ` +
            `${Math.floor(state.currentProgress)}/${state.secondsNeeded}s` +
            (state.taskType === 'STREAM_ON_DESKTOP'
              ? ' - Discord only counts a real stream with a viewer, which a browser cannot fake'
              : '')
        );
      }

      if (!state.completed) {
        const jitter = isVideo
          ? 1 + (deps.random() * 2 - 1) * config.videoJitter
          : 1 + deps.random() * config.heartbeatJitter;
        await deps.sleep(delay * jitter);
      }
    }

    deps.log(`Completed "${state.questName}"`);
  } finally {
    if (
      !isVideo &&
      !state.completed &&
      !suppressTerminal &&
      !deps.getRunError?.() &&
      deps.rateLimitGate.snapshot().until <= deps.now()
    ) {
      await endHeartbeat(state, stores, deps);
    }
  }
}

async function runQueue(
  states: QuestState[],
  stores: Stores,
  deps: EngineDeps,
  config: EngineConfig
): Promise<number> {
  const queue = states.filter((state) => !state.completed);
  if (queue.length === 0) return 0;

  const workers = Math.min(config.concurrency, queue.length);
  deps.log(
    workers > 1
      ? `Running ${queue.length} quest(s), ${workers} at a time.`
      : `Running ${queue.length} quest(s), one at a time.`
  );

  let failures = 0;

  const worker = async () => {
    await deps.sleep(deps.random() * WORKER_STAGGER_MS);

    while (!deps.isCancelled()) {
      const state = queue.shift();
      if (!state) return;

      try {
        await runQuest(state, stores, deps, config);
      } catch (error) {
        if (error instanceof CancelledError) {
          emitQuestUpdate(state, deps);
          return;
        }
        if (
          error instanceof CircuitBreakerError ||
          error instanceof RateLimitPauseError ||
          error instanceof DiagnosticError
        ) {
          deps.tripRun?.(error);
          emitQuestUpdate(state, deps);
          return;
        }
        deps.error(errorMessage(error));
        failures += 1;
        emitQuestUpdate(state, deps, { failed: true });
      }
    }
  };

  await Promise.all(Array.from({ length: workers }, worker));
  return failures;
}

async function runCycle(
  cycle: number,
  deps: EngineDeps,
  config: EngineConfig,
  context: RunContext
): Promise<RunResult> {
  deps.emit({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_PHASE', data: { phase: 'scanning' } });
  const stores = await ensureStores(context, deps);

  const { quests, access } = await readQuests(stores, deps);
  const suspendedUntil = access.suspendedUntil;
  const suspendedUntilMs = suspendedUntil === null ? NaN : Date.parse(suspendedUntil);
  const suspendedActive =
    access.isSuspended ||
    (suspendedUntil !== null &&
      (!Number.isFinite(suspendedUntilMs) || suspendedUntilMs > deps.now()));
  if (suspendedActive) {
    throw new QuestAccessSuspendedError(
      `Quest access is suspended${suspendedUntil ? ` until ${suspendedUntil}` : ''}`
    );
  }

  const now = deps.now();
  const excluded = new Set(access.excludedQuestIds);
  const available = quests.filter((quest) => !excluded.has(quest.id));
  const live = available.filter((quest) => isLiveQuest(quest, now));
  const liveIds = new Set(live.map((quest) => quest.id));
  const inactive = available
    .filter((quest) => !liveIds.has(quest.id))
    .map((quest) => inactivePayload(quest));
  if (excluded.size > 0 && cycle === 1) {
    deps.log(`Skipping ${excluded.size} quest(s) excluded from this account.`);
  }
  const unsupported = live.filter((quest) => findTask(quest) === null);
  if (cycle === 1) {
    for (const quest of unsupported) {
      deps.log(`Not supported: "${questNameOf(quest)}" needs ${taskTypesOf(quest)}`);
    }
  }

  const runnable = live.filter((candidate) => findTask(candidate) !== null);

  const enrolled = runnable.filter(isEnrolled);
  const pending = runnable.filter((quest) => !isEnrolled(quest));

  if (runnable.length === 0) {
    if (cycle === 1) deps.log('No uncompleted active quests found.');
  }

  const states = enrolled.map(initializeQuestState);
  const blocked: BlockedEnrollment[] = [];
  const blockedUntil = access.enrollmentBlockedUntil;
  const blockedUntilMs = blockedUntil === null ? NaN : Date.parse(blockedUntil);
  const enrollmentBlocked =
    blockedUntil !== null &&
    (!Number.isFinite(blockedUntilMs) || blockedUntilMs > now);

  if (pending.length > 0 && config.autoEnroll) {
    if (enrollmentBlocked) {
      deps.log(`${pending.length} quest(s) cannot be accepted until ${blockedUntil}.`);
      for (const quest of pending) {
        blocked.push({ quest, reason: 'enrollmentBlocked', regionLocked: false });
      }
    } else {
      deps.log(`Accepting ${pending.length} quest(s) that are not enrolled yet...`);
      emitList(
        [
          ...states.map((state) => questStateRow(state)),
          ...pending.map((quest) => questRowPayload(quest, { enrolling: true })),
          ...inactive
        ],
        deps
      );

      const result = await enrollPending(stores.api, pending, deps, (_quest, ok, entry) => {
        if (!ok && entry) emitBlockedUpdate(entry, deps);
      });
      states.push(...result.accepted.map(initializeQuestState));
      blocked.push(...result.blocked);
    }
  } else if (pending.length > 0) {
    deps.log(`${pending.length} quest(s) are not accepted yet; auto-accept is off.`);
    for (const quest of pending) {
      blocked.push({ quest, reason: 'not accepted', regionLocked: false });
    }
  }

  const ordered = orderStates(states);
  const listed = ordered.map((state) => questStateRow(state));
  listed.push(...blocked.map(blockedPayload));
  listed.push(...unsupported.map((quest) => skippedPayload(quest, unsupportedReasonOf(quest))));
  listed.push(...inactive);
  emitList(listed, deps);

  const locked = blocked.filter((entry) => entry.regionLocked).length;
  if (locked > 0 && cycle === 1) {
    deps.warn(
      `${locked} quest(s) could not be accepted and look region-locked. ` +
        'Discord only offers those to accounts connecting from the eligible countries; ' +
        'nothing in the browser can change that.'
    );
  }

  const todo = ordered.filter((state) => !state.completed);
  if (todo.length === 0) {
    if (cycle === 1) deps.log('Nothing left to do - every available quest is already complete.');
    return { ran: 0, failures: 0, empty: states.length === 0 };
  }

  if (cycle === 1 && todo.length > 1) {
    deps.log(
      'Order: ' +
        todo.map((state) => `"${state.questName}"`).join(' -> ')
    );
  }

  deps.emit({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_PHASE', data: { phase: 'running' } });
  const failures = await runQueue(ordered, stores, deps, config);
  return { ran: todo.length, failures, empty: false };
}

export async function runEngine(deps: EngineDeps, settings: Settings): Promise<void> {
  const config = createEngineConfig(settings);
  deps.log(
    `Initializing... [concurrency ${config.concurrency}, ` +
      `auto-accept ${config.autoEnroll ? 'on' : 'off'}, ` +
      `re-scan ${config.autoRescan ? RESCAN_MS / 60000 + ' min' : 'off'}]`
  );

  const context: RunContext = { stores: null, userId: null };
  let totalFailures = 0;

  for (let cycle = 1; ; cycle++) {
    const result = await runCycle(cycle, deps, config, context);
    totalFailures += result.failures;
    const fatal = deps.getRunError?.();
    if (fatal) throw fatal;

    if (deps.isCancelled()) break;

    if (!config.autoRescan) {
      if (result.empty && result.ran === 0) {
        deps.emit({
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_DONE',
          data: { status: 'NO_ACTIVE_QUESTS' }
        });
      } else if (result.failures > 0) {
        deps.emit({
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_ERROR',
          data: { status: 'QUESTS_FAILED', count: result.failures }
        });
      } else {
        deps.emit({
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_DONE',
          data: { status: 'ALL_COMPLETED' }
        });
      }
      return;
    }

    const nextScanAt = deps.now() + RESCAN_MS;
    deps.emit({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_IDLE',
      data: { nextScanAt, failures: result.failures, ran: result.ran }
    });
    deps.log(`Cycle ${cycle} finished. Next scan in ${Math.round(RESCAN_MS / 60000)} min.`);

    await deps.sleep(RESCAN_MS);
    const afterSleepFatal = deps.getRunError?.();
    if (afterSleepFatal) throw afterSleepFatal;
    if (deps.isCancelled()) break;
  }

  const finalFatal = deps.getRunError?.();
  if (finalFatal) throw finalFatal;
  deps.log(`Stopped after ${totalFailures} failure(s) in total.`);
  deps.emit({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_DONE',
    data: { status: 'CANCELLED' }
  });
}
