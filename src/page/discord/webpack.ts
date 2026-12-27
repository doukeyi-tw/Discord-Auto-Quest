import { isRecord } from '../../shared/guard.ts';
import { WEBPACK_MAX_ATTEMPTS, WEBPACK_POLL_MS } from '../quests/config.ts';
import { CancelledError, DiagnosticError } from '../quests/errors.ts';

export interface WebpackModule {
  exports?: unknown;
}

export interface WebpackRequireLike {
  (id: string): unknown;
  c: Record<string, WebpackModule>;
}

interface DiscordWindow extends Window {
  webpackChunkdiscord_app?: unknown;
  $?: unknown;
}

type WebpackChunkTuple = [unknown[], Record<string, unknown>, (require: unknown) => unknown];

export interface WebpackWaitDeps {
  sleep(ms: number): Promise<void>;
  warn(...args: unknown[]): void;
  isCancelled(): boolean;
}

export function webpackRequireFrom(chunks: unknown): WebpackRequireLike | null {
  if (!Array.isArray(chunks)) return null;
  const first = chunks[0];
  if (!Array.isArray(first)) return null;
  const runtime = first[2];
  if (typeof runtime !== 'function') return null;
  const candidate = runtime as WebpackRequireLike;
  if (!isRecord(candidate.c)) return null;
  return Object.keys(candidate.c).length >= 10 ? candidate : null;
}

function probeWebpack(
  chunks: unknown[],
  discordWindow: DiscordWindow,
  warn: (...args: unknown[]) => void
): WebpackRequireLike | null {
  const originalJQuery = discordWindow.$;
  let removed = false;

  try {
    delete discordWindow.$;
    removed = true;
    const target = chunks as WebpackChunkTuple[];
    const runtime = target.push([[Symbol()], {}, (require) => require]);
    target.pop();
    if (typeof runtime !== 'function') return null;
    const candidate = runtime as WebpackRequireLike;
    return candidate.c && Object.keys(candidate.c).length >= 10 ? candidate : null;
  } catch (error) {
    warn('webpack probe failed, retrying:', error);
    return null;
  } finally {
    if (removed && originalJQuery !== undefined) {
      try {
        discordWindow.$ = originalJQuery;
      } catch (error) {
        warn('webpack probe could not restore window.$:', error);
      }
    }
  }
}

export async function waitForWebpack(deps: WebpackWaitDeps): Promise<WebpackRequireLike> {
  for (let attempts = 0; attempts < WEBPACK_MAX_ATTEMPTS; attempts++) {
    if (deps.isCancelled()) throw new CancelledError();
    const discordWindow = window as DiscordWindow;
    const chunks = discordWindow.webpackChunkdiscord_app;

    if (Array.isArray(chunks)) {
      const direct = webpackRequireFrom(chunks);
      if (direct) return direct;
      const probed = probeWebpack(chunks, discordWindow, deps.warn);
      if (probed) return probed;
    }

    await deps.sleep(WEBPACK_POLL_MS);
  }

  if (deps.isCancelled()) throw new CancelledError();
  throw new DiagnosticError('E_STRUCTURE_CHANGED', 'Discord webpack chunk never became available');
}
