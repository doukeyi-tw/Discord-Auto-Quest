import { isBoolean, isFiniteNumber, isRecord, isString } from './guard.ts';

export const SETTINGS_STORAGE_KEY = 'settings.v1';

export type LogLevel = 'silent' | 'error' | 'warn' | 'info';

export interface Settings {
  autoStart: boolean;
  autoEnroll: boolean;
  autoRescan: boolean;
  videoProbe: boolean;
  concurrency: number;
  videoStepMs: number;
  logLevel: LogLevel;
}

const LOG_LEVELS: readonly LogLevel[] = ['silent', 'error', 'warn', 'info'];

export const SETTINGS_LIMITS = {
  concurrency: { min: 1, max: 10 },
  videoStepMs: { min: 500, max: 5000 }
} as const;

export const DEFAULT_SETTINGS: Settings = {
  autoStart: true,
  autoEnroll: true,
  autoRescan: true,
  videoProbe: true,
  concurrency: 5,
  videoStepMs: 1000,
  logLevel: 'info'
};

function readBoolean(
  record: Record<string, unknown>,
  key: keyof Settings,
  fallback: boolean
): boolean {
  const value = record[key];
  return isBoolean(value) ? value : fallback;
}

function readClamped(
  record: Record<string, unknown>,
  key: keyof Settings,
  min: number,
  max: number,
  fallback: number,
  integer: boolean
): number {
  const value = record[key];
  if (!isFiniteNumber(value)) return fallback;
  const normalized = integer ? Math.round(value) : value;
  return Math.min(max, Math.max(min, normalized));
}

function readLogLevel(record: Record<string, unknown>): LogLevel {
  const value = record.logLevel;
  if (!isString(value)) return DEFAULT_SETTINGS.logLevel;
  return (LOG_LEVELS as readonly string[]).includes(value)
    ? (value as LogLevel)
    : DEFAULT_SETTINGS.logLevel;
}

export function normalizeSettings(raw: unknown): Settings {
  if (!isRecord(raw)) return { ...DEFAULT_SETTINGS };

  return {
    autoStart: readBoolean(raw, 'autoStart', DEFAULT_SETTINGS.autoStart),
    autoEnroll: readBoolean(raw, 'autoEnroll', DEFAULT_SETTINGS.autoEnroll),
    autoRescan: readBoolean(raw, 'autoRescan', DEFAULT_SETTINGS.autoRescan),
    videoProbe: readBoolean(raw, 'videoProbe', DEFAULT_SETTINGS.videoProbe),
    concurrency: readClamped(
      raw,
      'concurrency',
      SETTINGS_LIMITS.concurrency.min,
      SETTINGS_LIMITS.concurrency.max,
      DEFAULT_SETTINGS.concurrency,
      true
    ),
    videoStepMs: readClamped(
      raw,
      'videoStepMs',
      SETTINGS_LIMITS.videoStepMs.min,
      SETTINGS_LIMITS.videoStepMs.max,
      DEFAULT_SETTINGS.videoStepMs,
      true
    ),
    logLevel: readLogLevel(raw)
  };
}
