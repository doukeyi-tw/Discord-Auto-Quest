import {
  PAGE_MESSAGE_PREFIX,
  parsePanelToEngineMessage,
  type EngineToPanelMessage
} from '../shared/protocol.ts';
import type { Settings } from '../shared/settings.ts';
import { RateLimitGate } from './quests/backoff.ts';
import { HEARTBEAT_MIN_SPACING_MS } from './quests/config.ts';
import {
  CancelledError,
  CircuitBreakerError,
  DiagnosticError,
  RateLimitPauseError,
  QuestAccessSuspendedError
} from './quests/errors.ts';
import { HeartbeatGate } from './quests/heartbeat.ts';
import { runEngine } from './quests/runner.ts';
import { circuitBreakerFrom, diagnosticOf } from './quests/safety.ts';
import type { EngineDeps } from './quests/types.ts';

const LOG_WEIGHTS: Record<Settings['logLevel'], number> = {
  silent: 0,
  error: 1,
  warn: 2,
  info: 3
};

export function installQuestEngine(targetWindow: Window = window): () => void {
  let started = false;
  let cancelRequested = false;
  let runError: Error | null = null;
  let activeThreshold = LOG_WEIGHTS.info;
  const pendingWaits = new Set<() => void>();

  const resolveWaits = () => {
    for (const resolve of pendingWaits) resolve();
    pendingWaits.clear();
  };

  const wait = (ms: number): Promise<void> => {
    if (cancelRequested) return Promise.resolve();
    return new Promise((resolve) => {
      const done = () => {
        clearTimeout(timer);
        pendingWaits.delete(done);
        resolve();
      };
      const timer = setTimeout(done, ms);
      pendingWaits.add(done);
    });
  };

  const emit = (message: EngineToPanelMessage) => {
    targetWindow.postMessage(message, targetWindow.location.origin);
  };

  const emitCancelled = () => {
    emit({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_DONE',
      data: { status: 'CANCELLED' }
    });
  };

  const requestCancel = () => {
    if (cancelRequested) return;
    cancelRequested = true;
    if (activeThreshold >= LOG_WEIGHTS.info) {
      console.info('[Discord Auto Quest] Stop requested - finishing the current step and stopping.');
    }
    resolveWaits();
  };

  const createDeps = (settings: Settings): EngineDeps => {
    const threshold = LOG_WEIGHTS[settings.logLevel];
    activeThreshold = threshold;
    const clock = {
      now: Date.now,
      random: Math.random,
      sleep: wait,
      isCancelled: () => cancelRequested
    };

    return {
      now: Date.now,
      random: Math.random,
      sleep: wait,
      emit,
      log: (...args: unknown[]) => {
        if (threshold >= 3) console.info('[Discord Auto Quest]', ...args);
      },
      warn: (...args: unknown[]) => {
        if (threshold >= 2) console.warn('[Discord Auto Quest]', ...args);
      },
      error: (...args: unknown[]) => {
        if (threshold >= 1) console.error('[Discord Auto Quest]', ...args);
      },
      isCancelled: () => cancelRequested,
      throwIfCancelled: () => {
        if (cancelRequested) throw new CancelledError();
      },
      tripRun: (error: Error) => {
        if (!runError) runError = error;
        requestCancel();
      },
      getRunError: () => runError,
      rateLimitGate: new RateLimitGate(clock),
      heartbeatGate: new HeartbeatGate(
        { now: Date.now, sleep: wait },
        HEARTBEAT_MIN_SPACING_MS
      )
    };
  };

  const finish = () => {
    cancelRequested = true;
    resolveWaits();
    targetWindow.removeEventListener('message', onMessage);
  };

  const start = async (settings: Settings) => {
    const deps = createDeps(settings);
    try {
      if (cancelRequested) {
        emitCancelled();
        return;
      }
      const lockManager = typeof navigator !== 'undefined' ? navigator.locks : undefined;
      const run = async () => {
        if (cancelRequested) {
          emitCancelled();
          return;
        }
        emit({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_STARTED', data: null });
        const pathname = targetWindow.location.pathname;
        if (typeof pathname === 'string' && !pathname.includes('/quest-home')) {
          throw new DiagnosticError('E_NOT_QUEST_HOME', `Not on /quest-home (${pathname})`);
        }
        await runEngine(deps, settings);
      };
      if (lockManager) {
        await lockManager.request(
          'discord-auto-quest-engine',
          { mode: 'exclusive', ifAvailable: true },
          async (lock) => {
            if (!lock) {
              emit({
                prefix: PAGE_MESSAGE_PREFIX,
                type: 'QUEST_ERROR',
                data: {
                  status: 'FAILED',
                  code: 'E_BUSY',
                  message: 'Another Discord tab is already running the quest engine'
                }
              });
              return;
            }
            await run();
          }
        );
      } else {
        await run();
      }
    } catch (error) {
      if (error instanceof CancelledError) {
        emitCancelled();
      } else if (error instanceof RateLimitPauseError) {
        deps.warn(error.message);
        emit({
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_ERROR',
          data: {
            status: 'RATE_LIMITED',
            message: error.message,
            until: error.until,
            retries: error.retries,
            code: 'E_RATE_LIMITED'
          }
        });
      } else if (error instanceof CircuitBreakerError) {
        deps.error(error);
        emit({
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_ERROR',
          data: { status: 'CIRCUIT_OPEN', message: error.message, code: error.code }
        });
      } else if (error instanceof QuestAccessSuspendedError) {
        deps.error(error);
        emit({
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_ERROR',
          data: { status: 'SUSPENDED', message: error.message, code: 'E_QUEST_RESTRICTED' }
        });
      } else if (error instanceof DiagnosticError) {
        deps.error(error);
        emit({
          prefix: PAGE_MESSAGE_PREFIX,
          type: 'QUEST_ERROR',
          data: { status: 'FAILED', message: error.message, code: error.code }
        });
      } else {
        const circuit = circuitBreakerFrom(error);
        if (circuit) {
          deps.error(circuit);
          emit({
            prefix: PAGE_MESSAGE_PREFIX,
            type: 'QUEST_ERROR',
            data: { status: 'CIRCUIT_OPEN', message: circuit.message, code: circuit.code }
          });
        } else {
          const diagnostic = diagnosticOf(error);
          deps.error(error);
          emit({
            prefix: PAGE_MESSAGE_PREFIX,
            type: 'QUEST_ERROR',
            data: { status: 'FAILED', message: diagnostic.message, code: diagnostic.code }
          });
        }
      }
    } finally {
      finish();
    }
  };

  const onMessage = (event: MessageEvent) => {
    if (event.source !== targetWindow) return;
    const message = parsePanelToEngineMessage(event.data);
    if (!message) return;

    if (message.type === 'QUEST_CANCEL') {
      requestCancel();
      if (!started) {
        emitCancelled();
        finish();
      }
      return;
    }

    if (message.type === 'QUEST_START' && !started) {
      started = true;
      void start(message.data.settings);
    }
  };

  targetWindow.addEventListener('message', onMessage);
  return finish;
}

if (typeof window !== 'undefined') installQuestEngine(window);
