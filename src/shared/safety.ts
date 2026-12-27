import { isBoolean, isFiniteNumber, isRecord, isString } from './guard.ts';
import { isDiagnosticCode, type DiagnosticCode } from './diagnostics.ts';

export const SAFETY_STATE_KEY = 'safety.v1';
export const BREAKER_TTL_MS = 10 * 60 * 1000;

interface SafetyBreaker {
  code: DiagnosticCode;
  message: string;
  until: number;
  at: number;
}

export interface SafetyState {
  breaker: SafetyBreaker | null;
  cooldownUntil: number;
  blockAutoStart: boolean;
  epoch: number;
}

export function normalizeSafetyState(raw: unknown): SafetyState {
  if (!isRecord(raw)) {
    return { breaker: null, cooldownUntil: 0, blockAutoStart: false, epoch: 0 };
  }
  let breaker: SafetyBreaker | null = null;
  if (isRecord(raw.breaker)) {
    const { code, message, until, at } = raw.breaker;
    if (isDiagnosticCode(code) && isString(message) && isFiniteNumber(until)) {
      breaker = {
        code,
        message,
        until,
        at: isFiniteNumber(at) ? at : 0
      };
    }
  }
  return {
    breaker,
    cooldownUntil: isFiniteNumber(raw.cooldownUntil) && raw.cooldownUntil > 0 ? raw.cooldownUntil : 0,
    blockAutoStart: isBoolean(raw.blockAutoStart) ? raw.blockAutoStart : false,
    epoch: isFiniteNumber(raw.epoch) && raw.epoch >= 0 ? Math.floor(raw.epoch) : 0
  };
}

export function isSafetyBreakerActive(state: SafetyState, now: number): boolean {
  return state.breaker !== null && state.breaker.until > now;
}
