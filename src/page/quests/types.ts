import type { QuestRow } from '../../shared/protocol.ts';
import type { NormalizedQuest, QuestTask } from '../../shared/quest-types.ts';
import type { RateLimitGate } from './backoff.ts';
import type { HeartbeatGate } from './heartbeat.ts';

export interface QuestsStoreLike {
  quests?: unknown;
  getQuest?(questId: string): unknown;
  getQuests?(): unknown;
}

export interface ChannelStoreLike {
  getSortedPrivateChannels?(): Array<{ id?: string }> | undefined;
  getAllThreadsForParent?(...args: unknown[]): unknown;
}

interface GuildVoiceChannel {
  id?: string;
  guild_id?: string;
}

export interface GuildChannelStoreLike {
  getAllGuilds?():
    | Record<string, { id?: string; VOCAL?: Array<{ channel?: GuildVoiceChannel }> }>
    | undefined;
  getSFWDefaultChannel?(...args: unknown[]): unknown;
}

export interface UserStoreLike {
  getCurrentUser?(): { id?: string } | null | undefined;
}

export interface ApiClientLike {
  get?(options: { url: string; body?: unknown }): Promise<unknown>;
  post(options: { url: string; body?: unknown }): Promise<unknown>;
}

export interface Stores {
  QuestsStore: QuestsStoreLike;
  ChannelStore: ChannelStoreLike | null;
  GuildChannelStore: GuildChannelStoreLike | null;
  UserStore: UserStoreLike | null;
  api: ApiClientLike;
}

export interface QuestState {
  quest: NormalizedQuest;
  taskType: string;
  task: QuestTask;
  secondsNeeded: number;
  currentProgress: number;
  completed: boolean;
  questName: string;
  errors: number;
  stalled: number;
  awaitingConfirmation: number;
  startedAt: number;
  startProgress: number;
  videoSpeed: number;
  videoCap: number;
  fullGrants: number;
  probeBlocked: boolean;
  lastStepAt: number;
}

export interface EngineDeps {
  now(): number;
  random(): number;
  sleep(ms: number): Promise<void>;
  emit(message: import('../../shared/protocol.ts').EngineToPanelMessage): void;
  log(...args: unknown[]): void;
  warn(...args: unknown[]): void;
  error(...args: unknown[]): void;
  isCancelled(): boolean;
  throwIfCancelled(): void;
  tripRun?(error: Error): void;
  getRunError?(): Error | null;
  rateLimitGate: RateLimitGate;
  heartbeatGate: HeartbeatGate;
}

export interface RunResult {
  ran: number;
  failures: number;
  empty: boolean;
}

export interface BlockedEnrollment {
  quest: NormalizedQuest;
  reason: string;
  regionLocked: boolean;
}

export type QuestRowOverrides = Partial<QuestRow>;
