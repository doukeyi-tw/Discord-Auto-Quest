import { DISCORD_MATCH_PATTERNS, isQuestHomeUrl } from '../shared/discord-hosts.ts';
import {
  parseRuntimeRequest,
  type BadgeState,
  type PanelControlMessage,
  type RuntimeRequest,
  type RuntimeResponse
} from '../shared/runtime-messages.ts';
import { applyBadgeSafely } from './badge.ts';
import { isNoReceiverError, PANEL_SCRIPT, PanelRouter } from './panel-injection.ts';
import { SafetyStateStore } from './safety-state.ts';
import type { SafetyState } from '../shared/safety.ts';
import { isTrustedSender } from './sender.ts';
import { isStaleLock, TabStateStore } from './session-state.ts';

const PAGE_SCRIPT = 'page/quest-code.js';
const CLAIM_CHECK_SCRIPT = 'page/claim-check.js';
const claimVerifyQueues = new Map<number, Promise<void>>();

const stateStore = new TabStateStore(chrome.storage.session);
const safetyStore = new SafetyStateStore(chrome.storage.local);
const hydrated = stateStore.hydrate().catch((error: unknown) => {
  console.error('[Discord Auto Quest] Could not restore session state:', error);
});
const ready = hydrated.then(() => restoreBadges());

const router = new PanelRouter({
  tabs: {
    query: (query) => chrome.tabs.query(query),
    sendMessage: (tabId, message) => chrome.tabs.sendMessage(tabId, message)
  },
  executeScript: async (tabId) => {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [0] },
      files: [PANEL_SCRIPT],
      world: 'ISOLATED'
    });
  },
  warn: (...args: unknown[]) => console.warn('[Discord Auto Quest]', ...args)
});

function errorMessage(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

async function setBadgeSafely(tabId: number, state: BadgeState): Promise<void> {
  await applyBadgeSafely(chrome.action, tabId, state, (...args: unknown[]) =>
    console.warn('[Discord Auto Quest]', ...args)
  );
}

async function restoreBadges(): Promise<void> {
  for (const [tabId, tabState] of stateStore.entries()) {
    try {
      const tab = await chrome.tabs.get(tabId);
      if (!tab.url || !isQuestHomeUrl(tab.url) || isStaleLock(tabState, Date.now())) {
        await setBadgeSafely(tabId, 'idle');
        await stateStore.remove(tabId);
        continue;
      }
      await setBadgeSafely(tabId, tabState.badge);
    } catch {
      try {
        await stateStore.remove(tabId);
      } catch (error: unknown) {
        console.warn('[Discord Auto Quest] Could not clear stale tab state:', error);
      }
    }
  }
}

async function persistSafety(
  update: () => Promise<SafetyState>
): Promise<RuntimeResponse> {
  const safety = await update();
  await broadcastControl({ type: 'SAFETY_STATE', state: safety });
  return { success: true, safety };
}

async function broadcastControl(message: PanelControlMessage): Promise<void> {
  try {
    const tabs = await chrome.tabs.query({ url: [...DISCORD_MATCH_PATTERNS] });
    for (const tab of tabs) {
      if (typeof tab.id !== 'number') continue;
      try {
        await chrome.tabs.sendMessage(tab.id, message);
      } catch (error: unknown) {
        if (!isNoReceiverError(error)) {
          console.warn('[Discord Auto Quest] Could not broadcast safety state:', error);
        }
      }
    }
  } catch (error: unknown) {
    console.warn('[Discord Auto Quest] Could not list Discord tabs:', error);
  }
}

async function handleRuntimeRequest(
  request: RuntimeRequest,
  sender: chrome.runtime.MessageSender
): Promise<RuntimeResponse> {
  const tabId = sender.tab?.id;
  if (typeof tabId !== 'number') return { success: false, error: 'Untrusted sender' };

  if (request.action === 'executeQuestCode') {
    await chrome.scripting.executeScript({
      target: { tabId, frameIds: [sender.frameId ?? 0] },
      files: [PAGE_SCRIPT],
      world: 'MAIN'
    });
    return { success: true };
  }

  if (request.action === 'verifyClaim') {
    const frameId = sender.frameId ?? 0;
    const task = async () => {
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        world: 'MAIN',
        func: (questId: string) => {
          document.documentElement.dataset.discordAutoQuestClaim = questId;
        },
        args: [request.questId]
      });
      await chrome.scripting.executeScript({
        target: { tabId, frameIds: [frameId] },
        world: 'MAIN',
        files: [CLAIM_CHECK_SCRIPT]
      });
    };
    const previous = claimVerifyQueues.get(tabId) ?? Promise.resolve();
    const next = previous.then(task, task);
    const tail = next.then(
      () => undefined,
      () => undefined
    );
    claimVerifyQueues.set(tabId, tail);
    void tail.finally(() => {
      if (claimVerifyQueues.get(tabId) === tail) claimVerifyQueues.delete(tabId);
    });
    await next;
    return { success: true };
  }

  if (request.action === 'getSafetyState') {
    return { success: true, safety: await safetyStore.snapshot() };
  }

  if (request.action === 'reportRateLimit') {
    return persistSafety(() => safetyStore.reportRateLimit(request.until));
  }

  if (request.action === 'tripBreaker') {
    return persistSafety(() => safetyStore.tripBreaker(request.code, request.message));
  }

  if (request.action === 'ackManualStart') {
    return persistSafety(() => safetyStore.ackManualStart());
  }

  if (request.action === 'forceReset') {
    await ready;
    const safety = await safetyStore.forceReset();
    for (const [id] of stateStore.entries()) {
      await stateStore.remove(id);
      try {
        await setBadgeSafely(id, 'idle');
      } catch (error: unknown) {
        console.warn('[Discord Auto Quest] Could not clear tab badge:', error);
      }
    }
    await broadcastControl({ type: 'FORCE_RESET' });
    await broadcastControl({ type: 'SAFETY_STATE', state: safety });
    return { success: true, safety };
  }

  await ready;
  await stateStore.setBadge(tabId, request.state);
  await setBadgeSafely(tabId, request.state);
  return { success: true };
}

chrome.runtime.onInstalled.addListener(() => {
  console.info('[Discord Auto Quest] Auto Quest extension installed');
});

chrome.runtime.onMessage.addListener((request: unknown, sender, sendResponse) => {
  if (!isTrustedSender(sender)) {
    sendResponse({ success: false, error: 'Untrusted sender' } satisfies RuntimeResponse);
    return false;
  }

  const parsed = parseRuntimeRequest(request);
  if (!parsed) {
    sendResponse({ success: false, error: 'Invalid request' } satisfies RuntimeResponse);
    return false;
  }

  void handleRuntimeRequest(parsed, sender)
    .then((response) => sendResponse(response))
    .catch((error: unknown) => {
      console.error('[Discord Auto Quest] Error handling runtime request:', error);
      sendResponse({ success: false, error: errorMessage(error) } satisfies RuntimeResponse);
    });
  return true;
});

chrome.tabs.onUpdated.addListener((tabId, changeInfo, tab) => {
  if (
    changeInfo.url === undefined &&
    changeInfo.status !== 'loading' &&
    changeInfo.status !== 'complete'
  ) {
    return;
  }
  const url = changeInfo.url ?? tab.url;
  if (changeInfo.status === 'loading') {
    void ready
      .then(async () => {
        await stateStore.remove(tabId);
        await setBadgeSafely(tabId, 'idle');
      })
      .catch((error: unknown) => {
        console.warn('[Discord Auto Quest] Could not clear reloaded tab state:', error);
      });
  }
  if (url) router.schedule(tabId, url);
});

chrome.tabs.onActivated.addListener(({ tabId }) => {
  void chrome.tabs
    .get(tabId)
    .then((tab) => {
      if (tab.url) router.schedule(tabId, tab.url);
    })
    .catch((error: unknown) =>
      console.warn('[Discord Auto Quest] Could not inspect the activated tab:', error)
    );
});

chrome.tabs.onRemoved.addListener((tabId) => {
  void ready
    .then(() => stateStore.remove(tabId))
    .catch((error: unknown) =>
      console.warn('[Discord Auto Quest] Could not clear tab state:', error)
    );
});

void ready
  .then(() => router.syncOpenTabs())
  .catch((error: unknown) =>
    console.error('[Discord Auto Quest] Service worker initialization failed:', error)
  );
