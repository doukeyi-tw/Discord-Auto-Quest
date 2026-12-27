const DIAGNOSTIC_CODES = [
  'E_NOT_ACCEPTED',
  'E_NOT_QUEST_HOME',
  'E_STRUCTURE_CHANGED',
  'E_NETWORK_TIMEOUT',
  'E_RATE_LIMITED',
  'E_AUTH_FAILED',
  'E_FORBIDDEN',
  'E_QUEST_RESTRICTED',
  'E_ACCOUNT_ANOMALY',
  'E_BUSY',
  'E_NO_RESPONSE',
  'E_UNKNOWN'
] as const;

export type DiagnosticCode = (typeof DIAGNOSTIC_CODES)[number];

export function isDiagnosticCode(value: unknown): value is DiagnosticCode {
  return typeof value === 'string' && (DIAGNOSTIC_CODES as readonly string[]).includes(value);
}
