import {
  BREAKER_TTL_MS,
  SAFETY_STATE_KEY,
  normalizeSafetyState,
  type SafetyState
} from '../shared/safety.ts';
import type { DiagnosticCode } from '../shared/diagnostics.ts';

interface SafetyStorageArea {
  get(key: string): Promise<Record<string, unknown>>;
  set(items: Record<string, unknown>): Promise<void>;
}

export class SafetyStateStore {
  private readonly storage: SafetyStorageArea;
  private state: SafetyState = normalizeSafetyState(null);
  private writeChain: Promise<void> = Promise.resolve();
  private readonly ready: Promise<void>;

  constructor(storage: SafetyStorageArea) {
    this.storage = storage;
    this.ready = this.hydrate();
  }

  private async hydrate(): Promise<void> {
    const raw = await this.storage.get(SAFETY_STATE_KEY);
    this.state = normalizeSafetyState(raw[SAFETY_STATE_KEY]);
  }

  private prune(state: SafetyState, now: number): SafetyState {
    const breaker = state.breaker !== null && state.breaker.until > now ? state.breaker : null;
    const cooldownUntil = state.cooldownUntil > now ? state.cooldownUntil : 0;
    if (breaker === state.breaker && cooldownUntil === state.cooldownUntil) return state;
    return { ...state, breaker, cooldownUntil };
  }

  private async mutate(
    update: (state: SafetyState, now: number) => SafetyState,
    now: number = Date.now()
  ): Promise<SafetyState> {
    await this.ready;
    let result: SafetyState = this.state;
    const write = this.writeChain.then(async () => {
      const next = this.prune(update(this.prune(this.state, now), now), now);
      this.state = next;
      await this.storage.set({ [SAFETY_STATE_KEY]: next });
      result = next;
    });
    this.writeChain = write.then(
      () => undefined,
      () => undefined
    );
    await write;
    return result;
  }

  async snapshot(now: number = Date.now()): Promise<SafetyState> {
    await this.ready;
    const pruned = this.prune(this.state, now);
    if (pruned !== this.state) {
      return this.mutate((state) => state, now);
    }
    return pruned;
  }

  async reportRateLimit(
    until: number,
    now: number = Date.now()
  ): Promise<SafetyState> {
    return this.mutate(
      (state) => ({
        ...state,
        cooldownUntil: Math.max(state.cooldownUntil, until),
        blockAutoStart: true,
        epoch: state.epoch + 1
      }),
      now
    );
  }

  async tripBreaker(
    code: DiagnosticCode,
    message: string,
    now: number = Date.now()
  ): Promise<SafetyState> {
    return this.mutate((state) => {
      const existing = state.breaker !== null && state.breaker.until > now ? state.breaker : null;
      const breaker =
        existing ??
        {
          code,
          message,
          until: now + BREAKER_TTL_MS,
          at: now
        };
      return {
        ...state,
        breaker,
        blockAutoStart: true,
        epoch: state.epoch + 1
      };
    }, now);
  }

  async ackManualStart(now: number = Date.now()): Promise<SafetyState> {
    return this.mutate((state) => {
      const activeBreaker = state.breaker !== null && state.breaker.until > now;
      const activeCooldown = state.cooldownUntil > now;
      if (activeBreaker || activeCooldown) return state;
      return { ...state, breaker: null, cooldownUntil: 0, blockAutoStart: false };
    }, now);
  }

  async forceReset(now: number = Date.now()): Promise<SafetyState> {
    return this.mutate((state) => {
      const activeBreaker = state.breaker !== null && state.breaker.until > now;
      const activeCooldown = state.cooldownUntil > now;
      return {
        ...state,
        breaker: activeBreaker ? state.breaker : null,
        cooldownUntil: activeCooldown ? state.cooldownUntil : 0,
        blockAutoStart: activeBreaker || activeCooldown ? state.blockAutoStart : false,
        epoch: state.epoch + 1
      };
    }, now);
  }
}
