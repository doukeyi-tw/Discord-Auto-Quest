import { isFiniteNumber, isRecord, isString } from '../../shared/guard.ts';
import { BACKOFF_BASE_MS, BACKOFF_MAX_MS, RATE_LIMIT_MIN_BACKOFF_MS } from './config.ts';

interface BackoffClock {
  now(): number;
  random(): number;
  sleep(ms: number): Promise<void>;
  isCancelled?(): boolean;
}

export function statusOf(error: unknown): number {
  if (!isRecord(error)) return 0;
  if (isFiniteNumber(error.status)) return error.status;
  const response = error.response;
  if (isRecord(response) && isFiniteNumber(response.status)) return response.status;
  return 0;
}

export function isRateLimit(error: unknown): boolean {
  return statusOf(error) === 429;
}

export function isRefusal(error: unknown): boolean {
  const status = statusOf(error);
  return status >= 400 && status < 500 && status !== 429;
}

function parseRetryAfterValue(value: unknown, now: number = Date.now()): number {
  if (isFiniteNumber(value)) return Math.max(0, value * 1000);
  if (isString(value)) {
    const parsed = Number(value);
    if (Number.isFinite(parsed)) return Math.max(0, parsed * 1000);
    const date = Date.parse(value);
    if (Number.isFinite(date)) return Math.max(0, date - now);
  }
  return 0;
}

function headerValue(headers: unknown, name: string): unknown {
  if (headers === null || headers === undefined) return undefined;
  if (isRecord(headers)) {
    for (const [key, value] of Object.entries(headers)) {
      if (key.toLowerCase() === name) return value;
    }
  }
  if (typeof (headers as { get?: unknown }).get === 'function') {
    try {
      return (headers as { get(key: string): unknown }).get(name);
    } catch {
      return undefined;
    }
  }
  return undefined;
}

export function retryAfterMs(error: unknown, now: number = Date.now()): number {
  if (!isRecord(error)) return 0;

  const body = isRecord(error.body) ? error.body : null;
  const response = isRecord(error.response) ? error.response : null;
  const responseBody = response && isRecord(response.body) ? response.body : null;

  for (const value of [
    body?.retry_after,
    body?.retryAfter,
    responseBody?.retry_after,
    responseBody?.retryAfter
  ]) {
    const ms = parseRetryAfterValue(value, now);
    if (ms > 0) return ms;
  }

  for (const headers of [error.headers, response?.headers]) {
    const value = headerValue(headers, 'retry-after') ?? headerValue(headers, 'x-ratelimit-reset-after');
    const ms = parseRetryAfterValue(value, now);
    if (ms > 0) return ms;
  }

  return 0;
}

export function backoffDelay(
  error: unknown,
  attempt: number,
  random: () => number = Math.random
): number {
  const serverFloor = retryAfterMs(error);
  const floor = isRateLimit(error)
    ? Math.max(serverFloor, RATE_LIMIT_MIN_BACKOFF_MS)
    : serverFloor;
  const exponential = Math.min(
    BACKOFF_BASE_MS * 2 ** Math.max(0, attempt - 1),
    BACKOFF_MAX_MS
  );
  const base = Math.max(exponential, floor);
  const jittered = base * (0.5 + random() * 0.5);
  return Math.max(floor, Math.min(BACKOFF_MAX_MS, jittered));
}

export class RateLimitGate {
  private until = 0;
  private retries = 0;
  private timeouts = 0;
  private readonly clock: BackoffClock;

  constructor(clock: BackoffClock) {
    this.clock = clock;
  }

  note(error: unknown, attempt: number = 1): void {
    const delay = backoffDelay(error, attempt, this.clock.random);
    this.until = Math.max(this.until, this.clock.now() + delay);
    this.retries += 1;
  }

  markSuccess(): void {
    this.retries = 0;
    this.timeouts = 0;
  }

  noteTimeout(): number {
    this.timeouts += 1;
    return this.timeouts;
  }

  snapshot(): { until: number; retries: number } {
    return { until: this.until, retries: this.retries };
  }

  async wait(): Promise<void> {
    while (!this.clock.isCancelled?.()) {
      const remaining = this.until - this.clock.now();
      if (remaining <= 0) return;
      await this.clock.sleep(remaining + this.clock.random() * 1000);
    }
  }
}

export function describeError(error: unknown): string {
  if (error == null) return 'unknown error';
  if (isString(error)) return error;

  const record = isRecord(error) ? error : {};
  const status = statusOf(error);
  const body = isRecord(record.body) ? record.body : {};
  const errors = isRecord(body.errors) ? body.errors : {};
  const code = body.code ?? record.code;
  const rawMessage =
    body.message ??
    errors.message ??
    (isString(record.message) && record.message.length > 0 ? record.message : null);
  const message = isString(rawMessage) ? rawMessage : null;
  const retryAfter = body.retry_after ?? body.retryAfter;

  const parts: string[] = [];
  if (status) parts.push(`HTTP ${status}`);
  if (code != null && code !== status) parts.push(`code ${String(code)}`);
  if (retryAfter != null) parts.push(`retry_after ${String(retryAfter)}s`);
  if (message && !message.startsWith('HTTP ')) parts.push(message);

  if (parts.length > 0) return parts.join(' · ');
  if (error instanceof Error && error.message) return error.message;
  try {
    return JSON.stringify(error);
  } catch {
    return String(error);
  }
}

export function errorMessage(error: unknown): string {
  if (error instanceof Error) return error.message;
  return describeError(error);
}
