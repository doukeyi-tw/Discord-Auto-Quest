import type { BadgeState } from '../shared/runtime-messages.ts';

export const BADGES: Record<BadgeState, { text: string; color: string }> = {
  running: { text: '...', color: '#5865f2' },
  waiting: { text: 'ZZZ', color: '#747f8d' },
  done: { text: 'OK', color: '#3ba55d' },
  error: { text: '!', color: '#ed4245' },
  idle: { text: '', color: '#747f8d' }
};

export interface BadgeApi {
  setBadgeText(details: { tabId: number; text: string }): Promise<void>;
  setBadgeBackgroundColor(details: { tabId: number; color: string }): Promise<void>;
}

export async function applyBadge(
  api: BadgeApi,
  tabId: number,
  state: BadgeState
): Promise<void> {
  const badge = BADGES[state];
  await api.setBadgeText({ tabId, text: badge.text });
  if (badge.text) {
    await api.setBadgeBackgroundColor({ tabId, color: badge.color });
  }
}

export async function applyBadgeSafely(
  api: BadgeApi,
  tabId: number,
  state: BadgeState,
  warn: (...args: unknown[]) => void
): Promise<void> {
  try {
    await applyBadge(api, tabId, state);
  } catch (error) {
    warn('Could not update the badge:', error);
  }
}
