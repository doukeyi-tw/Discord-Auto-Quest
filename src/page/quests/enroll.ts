import { isRecord } from '../../shared/guard.ts';
import type { NormalizedQuest } from '../../shared/quest-types.ts';
import { apiPost } from './api.ts';
import { describeError, isRateLimit, statusOf } from './backoff.ts';
import { ENROLL_GAP_MS, ENROLL_JITTER, ENROLL_LOCATION, REQUEST_TIMEOUT_MS } from './config.ts';
import { DiagnosticError, RateLimitPauseError } from './errors.ts';
import { circuitBreakerFrom, isExplicitRegionLock, isTimeoutError } from './safety.ts';
import type { BlockedEnrollment, EngineDeps } from './types.ts';

function enrollBodies(quest: NormalizedQuest): Array<Record<string, unknown>> {
  return [
    {
      platform: 0,
      location: ENROLL_LOCATION,
      is_targeted: false,
      metadata_sealed: null,
      traffic_metadata_sealed: quest.trafficMetadataSealed
    },
    { location: ENROLL_LOCATION },
    {}
  ];
}

export async function enrollQuest(
  api: Parameters<typeof apiPost>[0],
  quest: NormalizedQuest
): Promise<{ ok: true } | { ok: false; error: unknown }> {
  let lastError: unknown;

  for (const body of enrollBodies(quest)) {
    try {
      await apiPost(
        api,
        {
          url: `/quests/${quest.id}/enroll`,
          body
        },
        REQUEST_TIMEOUT_MS
      );
      return { ok: true };
    } catch (error) {
      lastError = error;
      if (statusOf(error) !== 400) break;
    }
  }

  return { ok: false, error: lastError };
}

export function isRegionLocked(error: unknown): boolean {
  return isExplicitRegionLock(error);
}

export function enrollFailureReason(error: unknown): string {
  const status = statusOf(error);
  const body = isRecord(error) && isRecord(error.body) ? error.body : null;
  const errors = body && isRecord(body.errors) ? body.errors : null;
  const message =
    (body && typeof body.message === 'string' && body.message) ||
    (errors && typeof errors.message === 'string' && errors.message) ||
    null;
  if (message) return status ? `HTTP ${status}: ${message}` : message;
  if (status) return `HTTP ${status}`;
  if (isRecord(error) && typeof error.message === 'string') return error.message;
  return describeError(error);
}

export async function enrollPending(
  api: Parameters<typeof apiPost>[0],
  pending: NormalizedQuest[],
  deps: Pick<
    EngineDeps,
    'isCancelled' | 'random' | 'sleep' | 'log' | 'warn' | 'rateLimitGate' | 'throwIfCancelled' | 'tripRun'
  >,
  onProgress?: (quest: NormalizedQuest, ok: boolean, entry: BlockedEnrollment | null) => void
): Promise<{ accepted: NormalizedQuest[]; blocked: BlockedEnrollment[] }> {
  const accepted: NormalizedQuest[] = [];
  const blocked: BlockedEnrollment[] = [];

  for (const quest of pending) {
    if (deps.isCancelled()) break;
    await deps.rateLimitGate.wait();
    deps.throwIfCancelled();

    const name = quest.config.questName ?? quest.id;
    const result = await enrollQuest(api, quest);
    let entry: BlockedEnrollment | null = null;

    if (result.ok) {
      deps.rateLimitGate.markSuccess();
      deps.log(`Accepted "${name}"`);
      accepted.push(quest);
    } else {
      const circuit = circuitBreakerFrom(result.error);
      if (circuit) {
        deps.tripRun?.(circuit);
        throw circuit;
      }
      if (isRateLimit(result.error)) {
        deps.rateLimitGate.note(result.error, 1);
        const snapshot = deps.rateLimitGate.snapshot();
        throw new RateLimitPauseError(
          snapshot.until,
          snapshot.retries,
          `Rate limited while accepting "${name}": ${enrollFailureReason(result.error)}`
        );
      }
      if (isTimeoutError(result.error)) {
        throw new DiagnosticError(
          'E_NETWORK_TIMEOUT',
          `Network timeout while accepting "${name}": ${enrollFailureReason(result.error)}`
        );
      }
      entry = {
        quest,
        reason: enrollFailureReason(result.error),
        regionLocked: isRegionLocked(result.error)
      };
      deps.warn(`Could not accept "${name}": ${entry.reason}`, result.error);
      blocked.push(entry);
    }

    onProgress?.(quest, result.ok, entry);

    if (quest !== pending[pending.length - 1]) {
      await deps.sleep(ENROLL_GAP_MS * (1 + deps.random() * ENROLL_JITTER));
    }
  }

  return { accepted, blocked };
}
