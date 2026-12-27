import type { DiagnosticCode } from '../../shared/diagnostics.ts';
import { isRecord, isString } from '../../shared/guard.ts';
import { describeError, errorMessage, statusOf } from './backoff.ts';
import {
  CircuitBreakerError,
  DiagnosticError,
  QuestAccessSuspendedError,
  RateLimitPauseError
} from './errors.ts';

function bodyOf(error: unknown): Record<string, unknown> {
  if (!isRecord(error)) return {};
  if (isRecord(error.body)) return error.body;
  if (isRecord(error.response) && isRecord(error.response.body)) return error.response.body;
  return {};
}

export function circuitBreakerFrom(error: unknown): CircuitBreakerError | null {
  if (error instanceof CircuitBreakerError) return error;
  const status = statusOf(error);
  const record = isRecord(error) ? error : {};
  const body = bodyOf(error);
  const code = body.code ?? record.code;
  const suspended =
    body.is_quest_access_suspended === true ||
    body.isQuestAccessSuspended === true ||
    isString(body.quest_access_suspended_until) ||
    isString(body.questAccessSuspendedUntil);

  if (suspended) {
    return new CircuitBreakerError(
      'E_QUEST_RESTRICTED',
      status || 403,
      `Quest access is restricted: ${describeError(error)}`
    );
  }
  if (code === 40333 || code === 40002) {
    return new CircuitBreakerError(
      'E_ACCOUNT_ANOMALY',
      status || 403,
      `Discord account anomaly signal: ${describeError(error)}`
    );
  }
  if (status === 401 || code === 40001 || code === 50014) {
    return new CircuitBreakerError(
      'E_AUTH_FAILED',
      status || 401,
      `Discord authorization failed: ${describeError(error)}`
    );
  }
  if (status === 403) {
    return new CircuitBreakerError(
      'E_FORBIDDEN',
      403,
      `Discord rejected the request: ${describeError(error)}`
    );
  }
  return null;
}

export function isTimeoutError(error: unknown): boolean {
  if (error instanceof DiagnosticError) return error.code === 'E_NETWORK_TIMEOUT';
  return /timed out after \d+ms/i.test(errorMessage(error));
}

export function isExplicitRegionLock(error: unknown): boolean {
  const status = statusOf(error);
  if (status === 451) return true;
  const body = bodyOf(error);
  const message = `${String(body.message ?? '')} ${String(body.code ?? '')}`.toLowerCase();
  if (!message.trim()) return false;
  return /region|country|territory|location|地區|地区|區域|区域/.test(message);
}

export function diagnosticOf(error: unknown): { code: DiagnosticCode; message: string } {
  if (error instanceof DiagnosticError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof CircuitBreakerError) {
    return { code: error.code, message: error.message };
  }
  if (error instanceof RateLimitPauseError) {
    return { code: 'E_RATE_LIMITED', message: error.message };
  }
  if (error instanceof QuestAccessSuspendedError) {
    return { code: 'E_QUEST_RESTRICTED', message: error.message };
  }
  const message = errorMessage(error);
  if (/webpack|QuestsStore|API module|Could not read the quest list|Discord internals/i.test(message)) {
    return { code: 'E_STRUCTURE_CHANGED', message };
  }
  if (/timed out/i.test(message)) {
    return { code: 'E_NETWORK_TIMEOUT', message };
  }
  if (/not accepted/i.test(message)) {
    return { code: 'E_NOT_ACCEPTED', message };
  }
  if (/not on .*quest-home/i.test(message)) {
    return { code: 'E_NOT_QUEST_HOME', message };
  }
  return { code: 'E_UNKNOWN', message };
}
