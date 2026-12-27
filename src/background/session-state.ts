import { isFiniteNumber, isRecord } from '../shared/guard.ts';
import { isBadgeState, type BadgeState } from '../shared/runtime-messages.ts';

export const SESSION_STATE_KEY = 'tabState.v1';

interface TabState {
  badge: BadgeState;
  updatedAt: number;
}

const STALE_LOCK_MS = 90_000;

interface SessionStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

function parseState(raw: unknown): Map<number, TabState> {
  const states = new Map<number, TabState>();
  if (!isRecord(raw)) return states;

  for (const [key, value] of Object.entries(raw)) {
    const tabId = Number(key);
    if (!Number.isInteger(tabId) || tabId < 0) continue;
    if (!isRecord(value) || !isBadgeState(value.badge)) continue;
    states.set(tabId, {
      badge: value.badge,
      updatedAt: isFiniteNumber(value.updatedAt) ? value.updatedAt : 0
    });
  }

  return states;
}

export class TabStateStore {
  private readonly storage: SessionStorageArea;
  private states = new Map<number, TabState>();
  private writeChain: Promise<void> = Promise.resolve();

  constructor(storage: SessionStorageArea) {
    this.storage = storage;
  }

  async hydrate(): Promise<void> {
    const raw = await this.storage.get(SESSION_STATE_KEY);
    this.states = parseState(raw[SESSION_STATE_KEY]);
  }

  get(tabId: number): TabState | undefined {
    return this.states.get(tabId);
  }

  entries(): Array<[number, TabState]> {
    return [...this.states.entries()];
  }

  async setBadge(tabId: number, badge: BadgeState, now: number = Date.now()): Promise<void> {
    this.states.set(tabId, { badge, updatedAt: now });
    await this.persist();
  }

  async remove(tabId: number): Promise<void> {
    if (!this.states.delete(tabId)) return;
    await this.persist();
  }

  private persist(): Promise<void> {
    const record: Record<string, TabState> = {};
    for (const [tabId, state] of this.states) record[String(tabId)] = state;
    const write = this.writeChain.then(() =>
      this.storage.set({ [SESSION_STATE_KEY]: record })
    );
    this.writeChain = write.then(
      () => undefined,
      () => undefined
    );
    return write;
  }
}

export function isStaleLock(state: TabState, now: number): boolean {
  return (
    (state.badge === 'running' || state.badge === 'waiting') &&
    now - state.updatedAt > STALE_LOCK_MS
  );
}
