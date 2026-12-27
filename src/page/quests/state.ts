import { isFiniteNumber, isNonEmptyString, isRecord } from '../../shared/guard.ts';
import { normalizeProgressMap, normalizeQuest } from '../../shared/normalize.ts';
import { PAGE_MESSAGE_PREFIX, type QuestRow } from '../../shared/protocol.ts';
import type { NormalizedQuest, QuestTask } from '../../shared/quest-types.ts';
import { responseBody } from './api.ts';
import {
  SUPPORTED_TASK_TYPES,
  VIDEO_SPEED_CAP,
  VIDEO_SPEED_START
} from './config.ts';
import type {
  EngineDeps,
  QuestRowOverrides,
  QuestState,
  Stores
} from './types.ts';

const STATUS_KEYS = ['user_status', 'userStatus', 'quest_user_status', 'questUserStatus'] as const;

export function taskTypesOf(quest: NormalizedQuest): string {
  return quest.config.tasks.map((task) => task.type || task.key).join(', ');
}

export function findTask(quest: NormalizedQuest): QuestTask | null {
  const { tasks, joinOperator } = quest.config;
  if (tasks.length === 0) return null;
  if (joinOperator === 'and' && tasks.length > 1) return null;

  for (const type of SUPPORTED_TASK_TYPES) {
    const task = tasks.find((candidate) => candidate.type === type || candidate.key === type);
    if (task) return task;
  }

  return null;
}

export function unsupportedReasonOf(quest: NormalizedQuest): string {
  const types = taskTypesOf(quest);
  if (quest.config.joinOperator === 'and' && quest.config.tasks.length > 1) {
    return `unsupported:AND ${types}`;
  }
  return `unsupported:${types}`;
}

function progressForTask(quest: NormalizedQuest, task: QuestTask): number {
  const byKey = quest.userStatus.progress[task.key];
  if (isFiniteNumber(byKey)) return byKey;
  const byType = quest.userStatus.progress[task.type];
  if (isFiniteNumber(byType)) return byType;
  if (task.type === 'STREAM_ON_DESKTOP' && isFiniteNumber(quest.userStatus.streamProgressSeconds)) {
    return quest.userStatus.streamProgressSeconds;
  }
  return 0;
}

export function bestProgressFor(quest: NormalizedQuest, task: QuestTask): number {
  const direct = progressForTask(quest, task);
  if (quest.config.joinOperator !== 'or' || quest.config.tasks.length <= 1) return direct;

  let best = direct;
  for (const candidate of quest.config.tasks) {
    if (candidate === task) continue;
    best = Math.max(best, progressForTask(quest, candidate));
  }
  return best;
}

export function targetOf(quest: NormalizedQuest): number {
  return findTask(quest)?.target ?? 0;
}

export function questNameOf(quest: NormalizedQuest): string {
  return (
    quest.config.questName ??
    findTask(quest)?.title ??
    quest.config.application?.name ??
    'Unknown Quest'
  );
}

export function isLiveQuest(quest: NormalizedQuest, now: number): boolean {
  if (quest.config.tasks.length === 0) return false;
  if (quest.userStatus.completedAt || quest.userStatus.claimedAt) return false;
  if (!quest.config.expiresAt) return false;
  const expires = Date.parse(quest.config.expiresAt);
  return Number.isFinite(expires) && expires > now;
}

export function isEnrolled(quest: NormalizedQuest): boolean {
  return Boolean(quest.userStatus.enrolledAt);
}

export function initializeQuestState(quest: NormalizedQuest): QuestState {
  const task = findTask(quest);
  if (!task) throw new Error(`Quest "${quest.id}" has no supported task`);
  const secondsNeeded = task.target;
  const currentProgress = bestProgressFor(quest, task);

  return {
    quest,
    taskType: task.type,
    task,
    secondsNeeded,
    currentProgress,
    completed:
      Boolean(quest.userStatus.completedAt || quest.userStatus.claimedAt) ||
      (secondsNeeded > 0 && currentProgress >= secondsNeeded),
    questName: questNameOf(quest),
    errors: 0,
    stalled: 0,
    awaitingConfirmation: 0,
    startedAt: 0,
    startProgress: 0,
    videoSpeed: VIDEO_SPEED_START,
    videoCap: VIDEO_SPEED_CAP,
    fullGrants: 0,
    probeBlocked: false,
    lastStepAt: 0
  };
}

function secondsLeft(state: QuestState): number {
  return Math.max(0, state.secondsNeeded - state.currentProgress);
}

export function isVideoTaskType(type: string): boolean {
  return type.startsWith('WATCH_VIDEO');
}

export function orderStates(states: QuestState[]): QuestState[] {
  return [...states].sort((a, b) => secondsLeft(a) - secondsLeft(b));
}

function statusRecords(body: Record<string, unknown>): Record<string, unknown>[] {
  const records: Record<string, unknown>[] = [];
  for (const key of STATUS_KEYS) {
    const value = body[key];
    if (isRecord(value)) records.push(value);
  }
  return records;
}

function progressContainers(response: unknown): Record<string, unknown>[] {
  const body = responseBody(response);
  const containers: Record<string, unknown>[] = [body];
  for (const status of statusRecords(body)) containers.push(status);
  return containers;
}

function extractProgressMap(response: unknown): Record<string, number> {
  const progress: Record<string, number> = {};
  for (const container of progressContainers(response)) {
    const raw = container.progress;
    if (!(raw instanceof Map) && !isRecord(raw)) continue;
    Object.assign(progress, normalizeProgressMap(raw));
  }
  return progress;
}

export function readServerProgress(
  response: unknown,
  task: QuestTask,
  quest: NormalizedQuest
): number | null {
  const progress = extractProgressMap(response);
  const tasks =
    quest.config.joinOperator === 'or' && quest.config.tasks.length > 1
      ? quest.config.tasks
      : [task];
  let best: number | null = null;

  for (const candidate of tasks) {
    for (const key of [candidate.key, candidate.type]) {
      const value = progress[key];
      if (!isFiniteNumber(value)) continue;
      best = best === null ? value : Math.max(best, value);
    }
  }
  if (best !== null) return best;

  for (const container of progressContainers(response)) {
    const stream = container.stream_progress_seconds ?? container.streamProgressSeconds;
    if (isFiniteNumber(stream)) return stream;
  }

  const body = responseBody(response);
  return isFiniteNumber(body.timestamp) && isVideoTaskType(task.type) ? body.timestamp : null;
}

export function hasTrustedProgress(response: unknown, task: QuestTask): boolean {
  const progress = extractProgressMap(response);
  return isFiniteNumber(progress[task.key]) || isFiniteNumber(progress[task.type]);
}

export function hasCompletedAt(response: unknown): boolean {
  const body = responseBody(response);
  if (isNonEmptyString(body.completed_at) || isNonEmptyString(body.completedAt)) return true;
  for (const status of statusRecords(body)) {
    if (isNonEmptyString(status.completed_at) || isNonEmptyString(status.completedAt)) return true;
  }
  return false;
}

function etaSeconds(state: QuestState, now: number): number | null {
  const gained = state.currentProgress - state.startProgress;
  const elapsed = (now - state.startedAt) / 1000;
  if (gained <= 0 || elapsed < 1) return null;
  const remaining = state.secondsNeeded - state.currentProgress;
  if (remaining <= 0) return 0;
  return Math.round(remaining / (gained / elapsed));
}

export function questRowPayload(
  quest: NormalizedQuest,
  overrides: QuestRowOverrides = {}
): QuestRow {
  const base: QuestRow = {
    id: quest.id,
    name: questNameOf(quest),
    progress: 0,
    target: targetOf(quest),
    completed: false,
    failed: false,
    ineligible: false,
    claimed: Boolean(quest.userStatus.claimedAt),
    eta: null,
    ...overrides
  };
  return base;
}

export function questStateRow(
  state: QuestState,
  overrides: QuestRowOverrides = {}
): QuestRow {
  return questRowPayload(state.quest, {
    name: state.questName,
    progress: Math.floor(state.currentProgress),
    target: state.secondsNeeded,
    completed: state.completed,
    ...overrides
  });
}

export function emitQuestUpdate(
  state: QuestState,
  deps: Pick<EngineDeps, 'emit' | 'now'>,
  options: { completed?: boolean; failed?: boolean } = {}
): void {
  const completed = options.completed ?? false;
  const failed = options.failed ?? false;
  deps.emit({
    prefix: PAGE_MESSAGE_PREFIX,
    type: 'QUEST_UPDATE',
    data: questRowPayload(state.quest, {
      name: state.questName,
      progress: Math.floor(completed ? state.secondsNeeded : state.currentProgress),
      target: state.secondsNeeded,
      completed,
      failed,
      eta: completed || failed ? null : etaSeconds(state, deps.now())
    })
  });
}

export function syncProgressFromStore(
  state: QuestState,
  stores: Stores,
  deps: Pick<EngineDeps, 'emit' | 'now' | 'warn'>
): void {
  try {
    const raw = stores.QuestsStore.getQuest?.(state.quest.id);
    const fresh = normalizeQuest(raw);
    if (!fresh) return;

    if (fresh.userStatus.completedAt) {
      if (!state.completed) {
        state.completed = true;
        state.currentProgress = Math.max(state.currentProgress, state.secondsNeeded);
        emitQuestUpdate(state, deps, { completed: true });
      }
      return;
    }

    const value = bestProgressFor(fresh, state.task);
    if (value > state.currentProgress) state.currentProgress = value;
  } catch (error) {
    deps.warn(`Could not sync progress for "${state.questName}" from the store:`, error);
  }
}
