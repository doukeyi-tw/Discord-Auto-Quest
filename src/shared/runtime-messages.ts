import { isBoolean, isRecord, isString } from './guard.ts';
import { isDiagnosticCode, type DiagnosticCode } from './diagnostics.ts';
import { normalizeSafetyState, type SafetyState } from './safety.ts';

const BADGE_STATES = ['running', 'waiting', 'done', 'error', 'idle'] as const;

export type BadgeState = (typeof BADGE_STATES)[number];

export type RuntimeRequest =
  | { action: 'executeQuestCode' }
  | { action: 'status'; state: BadgeState }
  | { action: 'verifyClaim'; questId: string }
  | { action: 'getSafetyState' }
  | { action: 'reportRateLimit'; until: number; retries: number; message: string }
  | { action: 'tripBreaker'; code: DiagnosticCode; message: string }
  | { action: 'ackManualStart' }
  | { action: 'forceReset' };

export type RuntimeResponse =
  | { success: true; safety?: SafetyState }
  | { success: false; error: string };

export type PanelControlMessage =
  | { type: 'PANEL_PING' }
  | { type: 'ROUTE_CHANGED'; onQuestPage: boolean }
  | { type: 'FORCE_RESET' }
  | { type: 'SAFETY_STATE'; state: SafetyState };

export function isBadgeState(value: unknown): value is BadgeState {
  return isString(value) && (BADGE_STATES as readonly string[]).includes(value);
}

export function parseRuntimeRequest(value: unknown): RuntimeRequest | null {
  if (!isRecord(value) || !isString(value.action)) return null;
  if (value.action === 'executeQuestCode') return { action: 'executeQuestCode' };
  if (value.action === 'status' && isBadgeState(value.state)) {
    return { action: 'status', state: value.state };
  }
  if (value.action === 'verifyClaim' && isString(value.questId)) {
    const questId = value.questId;
    if (questId.length > 0 && questId.length <= 64) {
      return { action: 'verifyClaim', questId };
    }
  }
  if (value.action === 'getSafetyState') return { action: 'getSafetyState' };
  if (value.action === 'ackManualStart') return { action: 'ackManualStart' };
  if (value.action === 'forceReset') return { action: 'forceReset' };
  if (
    value.action === 'reportRateLimit' &&
    typeof value.until === 'number' &&
    Number.isFinite(value.until) &&
    typeof value.retries === 'number' &&
    Number.isFinite(value.retries) &&
    isString(value.message)
  ) {
    return {
      action: 'reportRateLimit',
      until: value.until,
      retries: value.retries,
      message: value.message
    };
  }
  if (value.action === 'tripBreaker' && isDiagnosticCode(value.code) && isString(value.message)) {
    return { action: 'tripBreaker', code: value.code, message: value.message };
  }
  return null;
}

export function parsePanelControlMessage(value: unknown): PanelControlMessage | null {
  if (!isRecord(value) || !isString(value.type)) return null;
  if (value.type === 'PANEL_PING') return { type: 'PANEL_PING' };
  if (value.type === 'ROUTE_CHANGED' && isBoolean(value.onQuestPage)) {
    return { type: 'ROUTE_CHANGED', onQuestPage: value.onQuestPage };
  }
  if (value.type === 'FORCE_RESET') return { type: 'FORCE_RESET' };
  if (value.type === 'SAFETY_STATE') {
    return { type: 'SAFETY_STATE', state: normalizeSafetyState(value.state) };
  }
  return null;
}

export function isRuntimeResponse(value: unknown): value is RuntimeResponse {
  if (!isRecord(value) || !isBoolean(value.success)) return false;
  if (value.safety !== undefined) {
    if (!isRecord(value.safety) || !isBoolean(value.safety.blockAutoStart)) return false;
    if (typeof value.safety.epoch !== 'number') return false;
  }
  return value.success || isString(value.error);
}
