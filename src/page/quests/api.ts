import { isRecord } from '../../shared/guard.ts';
import { REQUEST_TIMEOUT_MS } from './config.ts';
import { DiagnosticError } from './errors.ts';
import type { ApiClientLike } from './types.ts';

const inFlight = new Map<string, Promise<unknown>>();

export async function withTimeout<T>(
  promise: Promise<T>,
  timeoutMs: number,
  label: string
): Promise<T> {
  if (timeoutMs <= 0) return promise;

  let settled = false;
  const guarded = promise.then(
    (value) => {
      settled = true;
      return value;
    },
    (error: unknown) => {
      settled = true;
      throw error;
    }
  );
  void guarded.catch(() => undefined);

  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      if (!settled) {
        reject(new DiagnosticError('E_NETWORK_TIMEOUT', `${label} timed out after ${timeoutMs}ms`));
      }
    }, timeoutMs);
  });

  try {
    return await Promise.race([guarded, timeout]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

async function requestWithLatch(
  method: 'GET' | 'POST',
  url: string,
  timeoutMs: number,
  start: () => Promise<unknown>
): Promise<unknown> {
  const key = `${method} ${url}`;
  const existing = inFlight.get(key);
  if (existing) {
    void existing.catch(() => undefined);
    throw new DiagnosticError(
      'E_NETWORK_TIMEOUT',
      `${key} is still in flight after an earlier timeout`
    );
  }
  const tracked = (async () => start())();
  inFlight.set(key, tracked);
  void tracked
    .then(
      () => undefined,
      () => undefined
    )
    .then(() => {
      if (inFlight.get(key) === tracked) inFlight.delete(key);
    });
  return withTimeout(tracked, timeoutMs, key);
}

export async function apiPost(
  api: ApiClientLike,
  options: { url: string; body?: unknown },
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<unknown> {
  const post = api.post;
  if (typeof post !== 'function') {
    throw new DiagnosticError('E_STRUCTURE_CHANGED', 'Discord API client has no post()');
  }
  return requestWithLatch('POST', options.url, timeoutMs, () => api.post(options));
}

export async function apiGet(
  api: ApiClientLike,
  options: { url: string },
  timeoutMs: number = REQUEST_TIMEOUT_MS
): Promise<unknown> {
  const get = api.get;
  if (typeof get !== 'function') {
    throw new DiagnosticError('E_STRUCTURE_CHANGED', 'Discord API client has no get()');
  }
  return requestWithLatch('GET', options.url, timeoutMs, () => get(options));
}

export function responseBody(response: unknown): Record<string, unknown> {
  if (!isRecord(response)) return {};
  return isRecord(response.body) ? response.body : response;
}
