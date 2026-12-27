import { isBoolean, isFiniteNumber, isNonEmptyString, isRecord, isString } from './guard.ts';
import type {
  NormalizedQuest,
  QuestAccessState,
  QuestApplication,
  QuestConfig,
  QuestTask,
  QuestUserStatus
} from './quest-types.ts';

const QUEST_ID_PATTERN = /^[A-Za-z0-9_-]{1,64}$/;

function readValue(record: Record<string, unknown>, keys: readonly string[]): unknown {
  for (const key of keys) {
    const value = record[key];
    if (value !== undefined && value !== null) return value;
  }
  return undefined;
}

function readString(record: Record<string, unknown>, keys: readonly string[]): string | null {
  const value = readValue(record, keys);
  return isNonEmptyString(value) ? value : null;
}

function readNumber(record: Record<string, unknown>, keys: readonly string[]): number | null {
  const value = readValue(record, keys);
  return isFiniteNumber(value) ? value : null;
}

function readBoolean(record: Record<string, unknown>, keys: readonly string[]): boolean | null {
  const value = readValue(record, keys);
  return isBoolean(value) ? value : null;
}

function toIsoDate(value: unknown): string | null {
  if (isNonEmptyString(value)) return value;
  if (value instanceof Date && !Number.isNaN(value.getTime())) return value.toISOString();
  if (isFiniteNumber(value) && value > 0) {
    const ms = value < 1_000_000_000_000 ? value * 1000 : value;
    const date = new Date(ms);
    if (!Number.isNaN(date.getTime())) return date.toISOString();
  }
  return null;
}

function entriesOfCollection(raw: unknown): unknown[] {
  if (raw instanceof Map) return [...raw.values()];
  if (Array.isArray(raw)) return raw;
  if (isRecord(raw)) return Object.values(raw);
  return [];
}

function keyedEntriesOfCollection(raw: unknown): [string, unknown][] {
  if (raw instanceof Map) {
    return [...raw.entries()].map(([key, value]) => [String(key), value]);
  }
  if (Array.isArray(raw)) return raw.map((value, index) => [String(index), value]);
  if (isRecord(raw)) return Object.entries(raw);
  return [];
}

function readApplications(raw: unknown): QuestApplication[] {
  const applications: QuestApplication[] = [];

  for (const item of entriesOfCollection(raw)) {
    if (!isRecord(item)) continue;
    const id = readString(item, ['id']);
    if (!id) continue;
    applications.push({ id, name: readString(item, ['name']) });
  }

  return applications;
}

function readTasks(raw: unknown): QuestTask[] {
  const tasks: QuestTask[] = [];

  for (const [key, item] of keyedEntriesOfCollection(raw)) {
    if (!isRecord(item)) continue;
    const type = readString(item, ['type']) ?? key;
    if (!type) continue;
    tasks.push({
      key,
      type,
      target: Math.max(0, readNumber(item, ['target']) ?? 0),
      applications: readApplications(item.applications),
      eventName: readString(item, ['eventName', 'event_name']),
      title: readString(item, ['title']),
      description: readString(item, ['description'])
    });
  }

  return tasks;
}

interface TaskSelection {
  tasks: QuestTask[];
  joinOperator: 'and' | 'or';
}

function selectTaskConfig(config: Record<string, unknown>): TaskSelection {
  const rootJoinOperator = readString(config, ['joinOperator', 'join_operator']);
  const candidates = [
    readValue(config, ['taskConfigV2', 'task_config_v2']),
    readValue(config, ['taskConfig', 'task_config'])
  ];

  for (const candidate of candidates) {
    if (!isRecord(candidate)) continue;
    const tasks = readTasks(candidate.tasks);
    if (tasks.length === 0) continue;
    const joinOperator = readString(candidate, ['joinOperator', 'join_operator']) ?? rootJoinOperator;
    return { tasks, joinOperator: joinOperator === 'and' ? 'and' : 'or' };
  }

  return { tasks: [], joinOperator: rootJoinOperator === 'and' ? 'and' : 'or' };
}

function readApplication(config: Record<string, unknown>): QuestApplication | null {
  const raw = config.application;
  if (isRecord(raw)) {
    const id = readString(raw, ['id']) ?? readString(config, ['applicationId', 'application_id']);
    if (!id) return null;
    return { id, name: readString(raw, ['name']) };
  }

  const fallbackId = readString(config, ['applicationId', 'application_id']);
  if (!fallbackId) return null;
  return { id: fallbackId, name: readString(config, ['applicationName', 'application_name']) };
}

export function normalizeProgressMap(raw: unknown): Record<string, number> {
  const progress: Record<string, number> = {};

  for (const [key, item] of keyedEntriesOfCollection(raw)) {
    if (isFiniteNumber(item)) {
      progress[key] = item;
      continue;
    }
    if (!isRecord(item)) continue;
    const value = readNumber(item, ['value']);
    if (value !== null) progress[key] = value;
  }

  return progress;
}

function readUserStatus(questRecord: Record<string, unknown>): QuestUserStatus {
  const statusKeys = ['userStatus', 'user_status', 'questUserStatus', 'quest_user_status'];
  const progress: Record<string, number> = {};
  let enrolledAt: string | null = null;
  let completedAt: string | null = null;
  let claimedAt: string | null = null;
  let streamProgressSeconds: number | null = null;

  for (const key of statusKeys) {
    const raw = questRecord[key];
    if (!isRecord(raw)) continue;

    enrolledAt ??= toIsoDate(readValue(raw, ['enrolledAt', 'enrolled_at']));
    completedAt ??= toIsoDate(readValue(raw, ['completedAt', 'completed_at']));
    claimedAt ??= toIsoDate(readValue(raw, ['claimedAt', 'claimed_at']));
    streamProgressSeconds ??= readNumber(raw, ['streamProgressSeconds', 'stream_progress_seconds']);
    Object.assign(progress, normalizeProgressMap(raw.progress));
  }

  return {
    enrolledAt,
    completedAt,
    claimedAt,
    progress,
    streamProgressSeconds
  };
}

function readConfig(raw: Record<string, unknown>): QuestConfig {
  const selection = selectTaskConfig(raw);
  const messages = isRecord(raw.messages) ? raw.messages : {};
  const rewardsConfig = isRecord(raw.rewardsConfig)
    ? raw.rewardsConfig
    : isRecord(raw.rewards_config)
      ? raw.rewards_config
      : {};
  const rewardsExpireAt =
    toIsoDate(readValue(rewardsConfig, ['rewardsExpireAt', 'rewards_expire_at'])) ??
    toIsoDate(readValue(raw, ['rewardsExpireAt', 'rewards_expire_at']));

  return {
    tasks: selection.tasks,
    joinOperator: selection.joinOperator,
    expiresAt: toIsoDate(readValue(raw, ['expiresAt', 'expires_at'])),
    questName:
      readString(messages, ['questName', 'quest_name', 'gameTitle', 'game_title']) ??
      readString(raw, ['questName', 'quest_name']),
    application: readApplication(raw),
    rewardsExpireAt
  };
}

export function normalizeQuest(raw: unknown): NormalizedQuest | null {
  if (!isRecord(raw)) return null;
  const record = isRecord(raw.quest) ? raw.quest : raw;
  const id = readString(record, ['id']);
  if (!id || !QUEST_ID_PATTERN.test(id)) return null;
  const config = isRecord(record.config) ? record.config : {};

  return {
    id,
    config: readConfig(config),
    userStatus: readUserStatus(record),
    trafficMetadataSealed: readString(record, [
      'trafficMetadataSealed',
      'traffic_metadata_sealed'
    ])
  };
}

export function normalizeQuestList(raw: unknown): NormalizedQuest[] {
  const source = isRecord(raw) && 'quests' in raw ? raw.quests : raw;
  const quests: NormalizedQuest[] = [];
  const seen = new Set<string>();

  for (const item of entriesOfCollection(source)) {
    const quest = normalizeQuest(item);
    if (!quest || seen.has(quest.id)) continue;
    seen.add(quest.id);
    quests.push(quest);
  }

  return quests;
}

export function normalizeQuestAccessState(raw: unknown): QuestAccessState {
  if (!isRecord(raw)) {
    return {
      isSuspended: false,
      suspendedUntil: null,
      enrollmentBlockedUntil: null,
      excludedQuestIds: []
    };
  }

  const excludedRaw = readValue(raw, ['excludedQuests', 'excluded_quests']);
  const excludedQuestIds: string[] = [];

  for (const item of entriesOfCollection(excludedRaw)) {
    if (isString(item) && item.length > 0) {
      excludedQuestIds.push(item);
      continue;
    }
    if (!isRecord(item)) continue;
    const id = readString(item, ['id']);
    if (id) excludedQuestIds.push(id);
  }

  return {
    isSuspended: readBoolean(raw, ['isQuestAccessSuspended', 'is_quest_access_suspended']) ?? false,
    suspendedUntil: toIsoDate(
      readValue(raw, ['questAccessSuspendedUntil', 'quest_access_suspended_until'])
    ),
    enrollmentBlockedUntil: toIsoDate(
      readValue(raw, ['questEnrollmentBlockedUntil', 'quest_enrollment_blocked_until'])
    ),
    excludedQuestIds
  };
}
