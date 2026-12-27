import { DEFAULT_SETTINGS, type Settings } from '../../shared/settings.ts';

export const SUPPORTED_TASK_TYPES = [
  'WATCH_VIDEO',
  'PLAY_ON_DESKTOP',
  'STREAM_ON_DESKTOP',
  'PLAY_ACTIVITY',
  'WATCH_VIDEO_ON_MOBILE'
] as const;

export type SupportedTaskType = (typeof SUPPORTED_TASK_TYPES)[number];

export const WEBPACK_POLL_MS = 100;
export const WEBPACK_MAX_ATTEMPTS = 100;
export const MAX_STALLED_STEPS = 6;
export const BACKOFF_BASE_MS = 2000;
export const BACKOFF_MAX_MS = 120000;
export const RATE_LIMIT_MIN_BACKOFF_MS = 1500;
export const REQUEST_TIMEOUT_MS = 30000;
export const ENROLL_GAP_MS = 1200;
export const ENROLL_JITTER = 0.8;
export const ENROLL_LOCATION = 11;
export const WORKER_STAGGER_MS = 3000;
export const VIDEO_SPEED_START = 2;
export const VIDEO_SPEED_CAP = 10;
const VIDEO_SPEED_MAX = 20;
const VIDEO_SPEED_GROWTH = 1.5;
const VIDEO_SPEED_STEP = 1;
const VIDEO_PROBE_STEPS = 3;
const VIDEO_PROBE_STEP = 2;
export const MAX_CONSECUTIVE_ERRORS = 5;
export const MAX_RATE_LIMIT_RETRIES = 3;
export const MAX_CONSECUTIVE_TIMEOUTS = 3;
export const RESCAN_MS = 5 * 60000;
export const MAX_CONFIRM_STEPS = 3;
export const HEARTBEAT_MIN_SPACING_MS = 2000;
const VIDEO_JITTER = 0.15;
const HEARTBEAT_MS = 20000;
const HEARTBEAT_JITTER = 0.5;

export interface EngineConfig {
  concurrency: number;
  videoStepMs: number;
  videoJitter: number;
  heartbeatMs: number;
  heartbeatJitter: number;
  autoEnroll: boolean;
  autoRescan: boolean;
  videoProbe: boolean;
  videoSpeedGrowth: number;
  videoSpeedMax: number;
  videoSpeedStep: number;
  videoProbeSteps: number;
  videoProbeStep: number;
}

export function createEngineConfig(settings: Settings = DEFAULT_SETTINGS): EngineConfig {
  return {
    concurrency: settings.concurrency,
    videoStepMs: settings.videoStepMs,
    videoJitter: VIDEO_JITTER,
    heartbeatMs: HEARTBEAT_MS,
    heartbeatJitter: HEARTBEAT_JITTER,
    autoEnroll: settings.autoEnroll,
    autoRescan: settings.autoRescan,
    videoProbe: settings.videoProbe,
    videoSpeedGrowth: VIDEO_SPEED_GROWTH,
    videoSpeedMax: VIDEO_SPEED_MAX,
    videoSpeedStep: VIDEO_SPEED_STEP,
    videoProbeSteps: VIDEO_PROBE_STEPS,
    videoProbeStep: VIDEO_PROBE_STEP
  };
}
