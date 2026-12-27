import type { MessageKey } from './i18n.ts';

export type Translate = (key: MessageKey, substitutions?: string | string[]) => string;

export function formatEta(seconds: number | null | undefined): string {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return '';
  const total = Math.max(1, Math.ceil(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = String(total % 60).padStart(2, '0');
  return hours > 0
    ? `${hours}:${String(minutes).padStart(2, '0')}:${remainder}`
    : `${minutes}:${remainder}`;
}

export function normalizeQuestName(value: unknown): string {
  return String(value ?? '')
    .replace(/[「」『』【】]/g, '')
    .replace(/\s+/g, ' ')
    .trim()
    .replace(/任務$/, '')
    .trim()
    .toLowerCase();
}

const SKIP_REASON_KEYS: Record<string, MessageKey> = {
  enrollmentBlocked: 'reasonEnrollmentBlocked',
  expired: 'reasonExpired',
  'not accepted': 'reasonNotAccepted'
};

export function skipReasonText(reason: string | undefined, translate: Translate): string {
  if (!reason) return '';
  if (reason.startsWith('unsupported:')) {
    return `${translate('reasonUnsupported')} (${reason.slice('unsupported:'.length)})`;
  }
  const key = SKIP_REASON_KEYS[reason];
  return key ? translate(key) : reason;
}
