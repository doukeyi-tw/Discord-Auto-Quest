import { isRecord } from '../../shared/guard.ts';
import {
  normalizeQuestAccessState,
  normalizeQuestList
} from '../../shared/normalize.ts';
import type { NormalizedQuest, QuestAccessState } from '../../shared/quest-types.ts';
import { apiGet, responseBody } from '../quests/api.ts';
import { describeError, isRateLimit } from '../quests/backoff.ts';
import { DiagnosticError, RateLimitPauseError } from '../quests/errors.ts';
import { circuitBreakerFrom } from '../quests/safety.ts';
import { isQuestStore } from '../claim-status.ts';
import type {
  ApiClientLike,
  ChannelStoreLike,
  EngineDeps,
  GuildChannelStoreLike,
  QuestsStoreLike,
  Stores,
  UserStoreLike
} from '../quests/types.ts';
import { waitForWebpack, type WebpackRequireLike } from './webpack.ts';

interface ModuleMatch {
  value: unknown;
  moduleKey: string;
  exportKey: string;
}

type ModuleFilter = (candidate: unknown) => boolean;

function hasMethod(value: unknown, name: string): boolean {
  if (value === null || (typeof value !== 'object' && typeof value !== 'function')) return false;
  try {
    return typeof (value as Record<string, unknown>)[name] === 'function';
  } catch {
    return false;
  }
}

function isApiClient(value: unknown): value is ApiClientLike {
  return isRecord(value) && hasMethod(value, 'get') && hasMethod(value, 'post');
}

function isApiWrapper(value: unknown): boolean {
  if (!isRecord(value)) return false;
  return isApiClient(value.Bo) || isApiClient(value.tn);
}

const MODULE_FILTERS: Record<string, ModuleFilter> = {
  QuestsStore: isQuestStore,
  ChannelStore: (candidate) =>
    hasMethod(candidate, 'getSortedPrivateChannels') ||
    hasMethod(candidate, 'getAllThreadsForParent'),
  GuildChannelStore: (candidate) =>
    hasMethod(candidate, 'getAllGuilds') || hasMethod(candidate, 'getSFWDefaultChannel'),
  UserStore: (candidate) => hasMethod(candidate, 'getCurrentUser'),
  apiModule: isApiWrapper
};

export function findModules(
  webpackRequire: WebpackRequireLike,
  filters: Record<string, ModuleFilter>
): { values: Record<string, unknown>; matches: Record<string, ModuleMatch> } {
  const names = Object.keys(filters);
  const values: Record<string, unknown> = {};
  const matches: Record<string, ModuleMatch> = {};
  let remaining = names.length;

  for (const moduleKey of Object.keys(webpackRequire.c)) {
    const exports = webpackRequire.c[moduleKey]?.exports;
    if (exports === undefined || exports === null) continue;

    const candidates: Array<{ key: string; value: unknown }> = [
      { key: 'exports', value: exports }
    ];
    if (isRecord(exports)) {
      for (const key of Object.keys(exports)) {
        let value: unknown;
        try {
          value = exports[key];
        } catch {
          continue;
        }
        if (value !== undefined) candidates.push({ key, value });
      }
    }

    for (const candidate of candidates) {
      for (const name of names) {
        if (values[name] !== undefined) continue;
        const filter = filters[name];
        if (!filter) continue;
        let matched = false;
        try {
          matched = filter(candidate.value);
        } catch {
          matched = false;
        }
        if (!matched) continue;
        values[name] = candidate.value;
        matches[name] = {
          value: candidate.value,
          moduleKey,
          exportKey: candidate.key
        };
        remaining -= 1;
      }
    }

    if (remaining === 0) break;
  }

  return { values, matches };
}

function resolveApi(value: unknown): ApiClientLike | null {
  if (!isRecord(value)) return null;
  if (isApiClient(value.Bo)) return value.Bo;
  if (isApiClient(value.tn)) return value.tn;
  if (isApiClient(value)) return value;
  return null;
}

export function loadStores(
  webpackRequire: WebpackRequireLike,
  log: (...args: unknown[]) => void = () => {}
): Stores {
  const primary = findModules(webpackRequire, MODULE_FILTERS);
  const values = { ...primary.values };
  const matches = { ...primary.matches };

  if (!values.apiModule) {
    const fallback = findModules(webpackRequire, { apiModule: isApiClient });
    if (fallback.values.apiModule) {
      values.apiModule = fallback.values.apiModule;
      const match = fallback.matches.apiModule;
      if (match) matches.apiModule = match;
    }
  }

  const questsStore = values.QuestsStore;
  if (!questsStore) {
    throw new DiagnosticError(
      'E_STRUCTURE_CHANGED',
      'Could not locate QuestsStore - Discord internals may have changed'
    );
  }
  const api = resolveApi(values.apiModule);
  if (!api) {
    throw new DiagnosticError(
      'E_STRUCTURE_CHANGED',
      'Could not locate the HTTP API module - Discord internals may have changed'
    );
  }

  log(
    'Resolved modules:',
    Object.entries(matches)
      .map(([name, match]) => `${name}=${match.moduleKey}:${match.exportKey}`)
      .join(', ')
  );

  return {
    QuestsStore: questsStore as QuestsStoreLike,
    ChannelStore: (values.ChannelStore as ChannelStoreLike | undefined) ?? null,
    GuildChannelStore: (values.GuildChannelStore as GuildChannelStoreLike | undefined) ?? null,
    UserStore: (values.UserStore as UserStoreLike | undefined) ?? null,
    api
  };
}

function readRawStoreQuests(store: QuestsStoreLike): unknown {
  if (typeof store.getQuests === 'function') {
    try {
      const value = store.getQuests();
      if (value !== undefined && value !== null) return value;
    } catch {
      return store.quests;
    }
  }
  return store.quests;
}

export function getCurrentUserId(stores: Stores): string | null {
  try {
    const id = stores.UserStore?.getCurrentUser?.()?.id;
    return typeof id === 'string' && id.length > 0 ? id : null;
  } catch {
    return null;
  }
}

function mergeUntil(left: string | null, right: string | null): string | null {
  const values = [left, right].filter(
    (value): value is string => typeof value === 'string' && value.length > 0
  );
  if (values.length === 0) return null;
  let latest: string | null = null;
  let latestMs = -Infinity;
  for (const value of values) {
    const ms = Date.parse(value);
    if (!Number.isFinite(ms)) return value;
    if (ms > latestMs) {
      latest = value;
      latestMs = ms;
    }
  }
  return latest;
}

function mergeAccessState(a: QuestAccessState, b: QuestAccessState): QuestAccessState {
  return {
    isSuspended: a.isSuspended || b.isSuspended,
    suspendedUntil: mergeUntil(a.suspendedUntil, b.suspendedUntil),
    enrollmentBlockedUntil: mergeUntil(a.enrollmentBlockedUntil, b.enrollmentBlockedUntil),
    excludedQuestIds: [...new Set([...a.excludedQuestIds, ...b.excludedQuestIds])]
  };
}

function collectionSize(raw: unknown): number | null {
  if (raw instanceof Map) return raw.size;
  if (Array.isArray(raw)) return raw.length;
  if (isRecord(raw)) return Object.keys(raw).length;
  return null;
}

export async function readQuests(
  stores: Stores,
  deps: Pick<EngineDeps, 'warn' | 'rateLimitGate'>
): Promise<{ quests: NormalizedQuest[]; access: QuestAccessState }> {
  const storeAccess = normalizeQuestAccessState(stores.QuestsStore);
  const raw = readRawStoreQuests(stores.QuestsStore);
  const rawCount = collectionSize(raw);
  const recognized = rawCount !== null;
  const hasRawEntries = rawCount !== null && rawCount > 0;
  const storeQuests = normalizeQuestList(raw);

  const fetchApiBody = async (): Promise<Record<string, unknown>> => {
    await deps.rateLimitGate.wait();
    try {
      const response = await apiGet(stores.api, { url: '/quests/@me' });
      deps.rateLimitGate.markSuccess();
      return responseBody(response);
    } catch (error) {
      const circuit = circuitBreakerFrom(error);
      if (circuit) throw circuit;
      if (isRateLimit(error)) {
        deps.rateLimitGate.note(error, deps.rateLimitGate.snapshot().retries + 1);
        const snapshot = deps.rateLimitGate.snapshot();
        throw new RateLimitPauseError(
          snapshot.until,
          snapshot.retries,
          `Rate limited while reading quests: ${describeError(error)}`
        );
      }
      throw error;
    }
  };

  if (storeQuests.length > 0) {
    if (typeof stores.api.get !== 'function') {
      return { quests: storeQuests, access: storeAccess };
    }
    const body = await fetchApiBody();
    return {
      quests: storeQuests,
      access: mergeAccessState(storeAccess, normalizeQuestAccessState(body))
    };
  }

  if (typeof stores.api.get !== 'function') {
    if (!recognized || hasRawEntries) {
      throw new DiagnosticError(
        'E_STRUCTURE_CHANGED',
        'Could not read the quest list from Discord: store shape changed and API get() is unavailable'
      );
    }
    throw new DiagnosticError(
      'E_STRUCTURE_CHANGED',
      'Could not read the quest list from Discord: API get() is unavailable'
    );
  }

  try {
    const body = await fetchApiBody();
    const apiQuests = normalizeQuestList(body);
    const apiAccess = normalizeQuestAccessState(body);
    return {
      quests: apiQuests.length > 0 ? apiQuests : storeQuests,
      access: mergeAccessState(storeAccess, apiAccess)
    };
  } catch (error) {
    if (error instanceof RateLimitPauseError) throw error;
    if (
      error instanceof DiagnosticError &&
      (error.code === 'E_STRUCTURE_CHANGED' || error.code === 'E_NETWORK_TIMEOUT')
    ) {
      throw error;
    }
    const circuit = circuitBreakerFrom(error);
    if (circuit) throw circuit;
    if (!recognized || hasRawEntries) {
      const detail = error instanceof Error ? error.message : String(error);
      throw new DiagnosticError(
        'E_STRUCTURE_CHANGED',
        `Could not read the quest list from Discord: store entries could not be normalized and API fallback failed (${detail})`
      );
    }
    throw error;
  }
}

export async function loadStoresWithWebpack(
  deps: Pick<EngineDeps, 'sleep' | 'warn' | 'log' | 'isCancelled'>
): Promise<Stores> {
  const webpackRequire = await waitForWebpack({
    sleep: deps.sleep,
    warn: deps.warn,
    isCancelled: deps.isCancelled
  });
  return loadStores(webpackRequire, deps.log);
}
