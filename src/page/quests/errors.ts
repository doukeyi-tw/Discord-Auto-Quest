import type { DiagnosticCode } from '../../shared/diagnostics.ts';

export class CancelledError extends Error {
  constructor() {
    super('Run stopped by user');
    this.name = 'CancelledError';
  }
}

export class TerminalQuestError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'TerminalQuestError';
  }
}

export class QuestAccessSuspendedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'QuestAccessSuspendedError';
  }
}

export class DiagnosticError extends Error {
  readonly code: DiagnosticCode;

  constructor(code: DiagnosticCode, message: string) {
    super(message);
    this.name = 'DiagnosticError';
    this.code = code;
  }
}

export class RateLimitPauseError extends Error {
  readonly until: number;
  readonly retries: number;

  constructor(until: number, retries: number, message: string) {
    super(message);
    this.name = 'RateLimitPauseError';
    this.until = until;
    this.retries = retries;
  }
}

export class CircuitBreakerError extends Error {
  readonly code: DiagnosticCode;
  readonly status: number;

  constructor(code: DiagnosticCode, status: number, message: string) {
    super(message);
    this.name = 'CircuitBreakerError';
    this.code = code;
    this.status = status;
  }
}
