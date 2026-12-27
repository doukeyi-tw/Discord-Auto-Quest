import { isBoolean, isFiniteNumber, isNonEmptyString, isRecord, isString } from './guard.ts';
import { isDiagnosticCode, type DiagnosticCode } from './diagnostics.ts';
import { normalizeSettings, type Settings } from './settings.ts';

export const PAGE_MESSAGE_PREFIX = 'DISCORD_AUTO_QUEST';

export interface QuestRow {
  id: string;
  name: string;
  progress: number;
  target: number;
  completed: boolean;
  failed: boolean;
  ineligible: boolean;
  claimed: boolean;
  eta: number | null;
  skipped?: boolean;
  reason?: string;
  regionLocked?: boolean;
  enrolling?: boolean;
}

type QuestDoneStatus = 'NO_ACTIVE_QUESTS' | 'ALL_COMPLETED' | 'CANCELLED';

interface QuestIdleData {
  nextScanAt: number;
  failures: number;
  ran: number;
}

export type EngineToPanelMessage =
  | { prefix: typeof PAGE_MESSAGE_PREFIX; type: 'QUEST_STARTED'; data: null }
  | {
      prefix: typeof PAGE_MESSAGE_PREFIX;
      type: 'QUEST_PHASE';
      data: { phase: 'scanning' | 'running' };
    }
  | { prefix: typeof PAGE_MESSAGE_PREFIX; type: 'QUEST_LIST'; data: QuestRow[] }
  | { prefix: typeof PAGE_MESSAGE_PREFIX; type: 'QUEST_UPDATE'; data: QuestRow }
  | {
      prefix: typeof PAGE_MESSAGE_PREFIX;
      type: 'QUEST_CLAIM_STATUS';
      data: { questId: string; found: boolean; claimed: boolean };
    }
  | { prefix: typeof PAGE_MESSAGE_PREFIX; type: 'QUEST_IDLE'; data: QuestIdleData }
  | { prefix: typeof PAGE_MESSAGE_PREFIX; type: 'QUEST_DONE'; data: { status: QuestDoneStatus } }
  | {
      prefix: typeof PAGE_MESSAGE_PREFIX;
      type: 'QUEST_ERROR';
      data:
        | { status: 'QUESTS_FAILED'; count: number }
        | { status: 'FAILED'; message: string; code?: DiagnosticCode }
        | { status: 'SUSPENDED'; message: string; code?: DiagnosticCode }
        | {
            status: 'RATE_LIMITED';
            message: string;
            until: number;
            retries: number;
            code?: DiagnosticCode;
          }
        | { status: 'CIRCUIT_OPEN'; message: string; code?: DiagnosticCode };
    };

export type PanelToEngineMessage =
  | { prefix: typeof PAGE_MESSAGE_PREFIX; type: 'QUEST_START'; data: { settings: Settings } }
  | { prefix: typeof PAGE_MESSAGE_PREFIX; type: 'QUEST_CANCEL'; data: null };

function parseQuestRow(value: unknown): QuestRow | null {
  if (!isRecord(value)) return null;
  if (!isNonEmptyString(value.id) || !isString(value.name)) return null;
  if (!isFiniteNumber(value.progress) || !isFiniteNumber(value.target)) return null;
  if (
    !isBoolean(value.completed) ||
    !isBoolean(value.failed) ||
    !isBoolean(value.ineligible) ||
    !isBoolean(value.claimed)
  ) {
    return null;
  }
  if (value.eta !== null && !isFiniteNumber(value.eta)) return null;

  const row: QuestRow = {
    id: value.id,
    name: value.name,
    progress: value.progress,
    target: value.target,
    completed: value.completed,
    failed: value.failed,
    ineligible: value.ineligible,
    claimed: value.claimed,
    eta: value.eta
  };

  if (isString(value.reason)) row.reason = value.reason;
  if (isBoolean(value.skipped)) row.skipped = value.skipped;
  if (isBoolean(value.regionLocked)) row.regionLocked = value.regionLocked;
  if (isBoolean(value.enrolling)) row.enrolling = value.enrolling;

  return row;
}

function parseDoneStatus(value: unknown): QuestDoneStatus | null {
  if (value === 'NO_ACTIVE_QUESTS' || value === 'ALL_COMPLETED' || value === 'CANCELLED') {
    return value;
  }
  return null;
}

export function parseEngineToPanelMessage(value: unknown): EngineToPanelMessage | null {
  if (!isRecord(value) || value.prefix !== PAGE_MESSAGE_PREFIX || !isString(value.type)) {
    return null;
  }

  if (value.type === 'QUEST_LIST') {
    if (!Array.isArray(value.data)) return null;
    const rows: QuestRow[] = [];
    for (const item of value.data) {
      const row = parseQuestRow(item);
      if (!row) return null;
      rows.push(row);
    }
    return { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_LIST', data: rows };
  }

  if (value.type === 'QUEST_STARTED') {
    return { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_STARTED', data: null };
  }

  if (value.type === 'QUEST_PHASE') {
    if (!isRecord(value.data)) return null;
    const phase = value.data.phase;
    if (phase !== 'scanning' && phase !== 'running') return null;
    return { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_PHASE', data: { phase } };
  }

  if (value.type === 'QUEST_UPDATE') {
    const row = parseQuestRow(value.data);
    return row ? { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_UPDATE', data: row } : null;
  }

  if (value.type === 'QUEST_CLAIM_STATUS') {
    if (!isRecord(value.data)) return null;
    const { questId, found, claimed } = value.data;
    if (!isNonEmptyString(questId) || !isBoolean(found) || !isBoolean(claimed)) return null;
    return {
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_CLAIM_STATUS',
      data: { questId, found, claimed }
    };
  }

  if (value.type === 'QUEST_IDLE') {
    if (!isRecord(value.data)) return null;
    const { nextScanAt, failures, ran } = value.data;
    if (!isFiniteNumber(nextScanAt) || !isFiniteNumber(failures) || !isFiniteNumber(ran)) {
      return null;
    }
    return { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_IDLE', data: { nextScanAt, failures, ran } };
  }

  if (value.type === 'QUEST_DONE') {
    if (!isRecord(value.data)) return null;
    const status = parseDoneStatus(value.data.status);
    return status ? { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_DONE', data: { status } } : null;
  }

  if (value.type === 'QUEST_ERROR') {
    if (!isRecord(value.data)) return null;
    if (value.data.status === 'QUESTS_FAILED' && isFiniteNumber(value.data.count)) {
      return {
        prefix: PAGE_MESSAGE_PREFIX,
        type: 'QUEST_ERROR',
        data: { status: 'QUESTS_FAILED', count: value.data.count }
      };
    }
    if (
      (value.data.status === 'FAILED' ||
        value.data.status === 'SUSPENDED' ||
        value.data.status === 'CIRCUIT_OPEN') &&
      isString(value.data.message)
    ) {
      if (value.data.code !== undefined && !isDiagnosticCode(value.data.code)) return null;
      return {
        prefix: PAGE_MESSAGE_PREFIX,
        type: 'QUEST_ERROR',
        data: {
          status: value.data.status,
          message: value.data.message,
          ...(value.data.code !== undefined ? { code: value.data.code } : {})
        }
      };
    }
    if (
      value.data.status === 'RATE_LIMITED' &&
      isString(value.data.message) &&
      isFiniteNumber(value.data.until) &&
      isFiniteNumber(value.data.retries)
    ) {
      if (value.data.code !== undefined && !isDiagnosticCode(value.data.code)) return null;
      return {
        prefix: PAGE_MESSAGE_PREFIX,
        type: 'QUEST_ERROR',
        data: {
          status: 'RATE_LIMITED',
          message: value.data.message,
          until: value.data.until,
          retries: value.data.retries,
          ...(value.data.code !== undefined ? { code: value.data.code } : {})
        }
      };
    }
    return null;
  }

  return null;
}

export function parsePanelToEngineMessage(value: unknown): PanelToEngineMessage | null {
  if (!isRecord(value) || value.prefix !== PAGE_MESSAGE_PREFIX || !isString(value.type)) {
    return null;
  }

  if (value.type === 'QUEST_CANCEL') {
    return { prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL', data: null };
  }

  if (value.type === 'QUEST_START') {
    if (!isRecord(value.data) || !isRecord(value.data.settings)) return null;
    return {
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_START',
      data: { settings: normalizeSettings(value.data.settings) }
    };
  }

  return null;
}
