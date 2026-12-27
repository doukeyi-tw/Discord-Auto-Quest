import {
  PAGE_MESSAGE_PREFIX,
  parseEngineToPanelMessage,
  type EngineToPanelMessage,
  type PanelToEngineMessage,
  type QuestRow
} from '../shared/protocol.ts';
import {
  parsePanelControlMessage,
  type RuntimeRequest,
  type RuntimeResponse
} from '../shared/runtime-messages.ts';
import {
  DEFAULT_SETTINGS,
  SETTINGS_STORAGE_KEY,
  normalizeSettings,
  type Settings
} from '../shared/settings.ts';
import type { DiagnosticCode } from '../shared/diagnostics.ts';
import {
  BREAKER_TTL_MS,
  isSafetyBreakerActive,
  normalizeSafetyState,
  type SafetyState
} from '../shared/safety.ts';
import { BodyChildObserver } from './observer.ts';
import { CLAIM_FLASH_MS, waitForClaimConfirmation, type ClaimContext } from './panel/claim.ts';
import { formatEta } from './panel/format.ts';
import { currentLocale, publishLocale, t, type MessageKey } from './panel/i18n.ts';
import {
  AUTO_START_DELAY_MS,
  STATUS_RESET_MS,
  applyChrome,
  mountPanel,
  renderList,
  renderQuestUpdate,
  updateSummary,
  type ChromeState,
  type ChromeTone,
  type PanelElements
} from './panel/panel.ts';
import { questPriority, type RowContext } from './panel/rows.ts';

const STATUS_KEYS: Record<string, MessageKey> = {
  ALL_COMPLETED: 'statusAllCompleted',
  NO_ACTIVE_QUESTS: 'statusNoActiveQuests',
  QUESTS_FAILED: 'statusQuestsFailed',
  CANCELLED: 'statusCancelled',
  FAILED: 'buttonError',
  SUSPENDED: 'statusSuspended'
};

const DIAGNOSTIC_KEYS: Record<string, MessageKey> = {
  E_AUTH_FAILED: 'statusCircuitAuth',
  E_FORBIDDEN: 'statusCircuitForbidden',
  E_QUEST_RESTRICTED: 'statusCircuitQuestRestricted',
  E_ACCOUNT_ANOMALY: 'statusCircuitAccount',
  E_STRUCTURE_CHANGED: 'statusStructureChanged',
  E_NETWORK_TIMEOUT: 'statusNetworkTimeout',
  E_NOT_QUEST_HOME: 'statusNotQuestHome',
  E_NOT_ACCEPTED: 'statusNotAccepted',
  E_BUSY: 'statusBusy',
  E_NO_RESPONSE: 'statusNoResponse'
};

function statusText(status: string, count?: number): string {
  const key = STATUS_KEYS[status];
  if (!key) return t('statusDone');
  return count === undefined ? t(key) : t(key, [String(count)]);
}

function countOf(message: EngineToPanelMessage): number | undefined {
  if (message.type !== 'QUEST_ERROR' && message.type !== 'QUEST_IDLE') return undefined;
  return 'count' in message.data ? message.data.count : undefined;
}

const questStateCache = new Map<string, QuestRow>();
const pendingClaims = new Map<string, (confirmed: boolean) => void>();
const timers = new Set<ReturnType<typeof setTimeout>>();
let ui: PanelElements | null = null;
let observer: BodyChildObserver | null = null;
let isPanelExpanded = false;
let statusResetTimer: ReturnType<typeof setTimeout> | null = null;
let isRunning = false;
let isStopping = false;
let nextScanAt = 0;
let summaryTimer: ReturnType<typeof setInterval> | null = null;
let autoStartTimer: ReturnType<typeof setTimeout> | null = null;
let autoStartedFor: string | null = null;
let extensionInvalidated = false;
let safetyState: SafetyState = normalizeSafetyState(null);
let diagnosticText: string | null = null;
let cooldownUntil = 0;
let isStarting = false;
let needsForceReset = false;
let startWatchdogTimer: ReturnType<typeof setTimeout> | null = null;
let lockRefreshTimer: ReturnType<typeof setInterval> | null = null;
let lastReportedState: 'running' | 'waiting' | 'done' | 'error' | 'idle' | null = null;
let runState: ChromeState = { label: null, tone: 'idle', isRunning: false };
let activeLocale = currentLocale();
let localeTimer: ReturnType<typeof setInterval> | null = null;

function onQuestPage(): boolean {
  return window.location.pathname.includes('/quest-home');
}

function postToPage(message: PanelToEngineMessage): void {
  window.postMessage(message, window.location.origin);
}

function scheduleTimeout(callback: () => void, ms: number): void {
  const timer = setTimeout(() => {
    timers.delete(timer);
    callback();
  }, ms);
  timers.add(timer);
}

function errorMessageOf(error: unknown): string {
  if (typeof error === 'string') return error;
  if (error instanceof Error) return error.message;
  if (error !== null && typeof error === 'object') {
    const message = (error as { message?: unknown }).message;
    if (typeof message === 'string') return message;
  }
  return '';
}

function isExtensionContextInvalidated(error: unknown): boolean {
  const invalidated = /extension context invalidated/i.test(errorMessageOf(error));
  if (invalidated) extensionInvalidated = true;
  return invalidated;
}

function clearStatusResetTimer(): void {
  if (statusResetTimer === null) return;
  clearTimeout(statusResetTimer);
  timers.delete(statusResetTimer);
  statusResetTimer = null;
}

function stopSummaryTimer(): void {
  if (summaryTimer === null) return;
  clearInterval(summaryTimer);
  summaryTimer = null;
}

function clearStartWatchdog(): void {
  if (startWatchdogTimer === null) return;
  clearTimeout(startWatchdogTimer);
  startWatchdogTimer = null;
}

function stopLockRefresh(): void {
  if (lockRefreshTimer === null) return;
  clearInterval(lockRefreshTimer);
  lockRefreshTimer = null;
}

function clearAutoStartTimer(): void {
  if (autoStartTimer === null) return;
  clearTimeout(autoStartTimer);
  autoStartTimer = null;
}

function clearAllTimers(): void {
  for (const timer of timers) clearTimeout(timer);
  timers.clear();
  statusResetTimer = null;
  clearAutoStartTimer();
  clearStartWatchdog();
  stopLockRefresh();
  stopSummaryTimer();
}

function highlightCard(card: HTMLElement): void {
  const previousOutline = card.style.outline;
  const previousOffset = card.style.outlineOffset;
  card.style.outline = '2px solid #5865f2';
  card.style.outlineOffset = '4px';
  scheduleTimeout(() => {
    card.style.outline = previousOutline;
    card.style.outlineOffset = previousOffset;
  }, CLAIM_FLASH_MS);
}

function createClaimContext(): ClaimContext {
  return {
    document,
    host: ui?.host ?? null,
    highlight: highlightCard
  };
}

function createRowContext(): RowContext {
  return {
    document,
    t,
    claim: createClaimContext(),
    scheduleTimeout,
    onClaimed: markClaimed,
    verifyClaim,
    isClaimPending: (questId) => pendingClaims.has(questId)
  };
}

async function verifyClaim(quest: QuestRow): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    let backgroundFailed = false;
    const finish = (confirmed: boolean) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      pendingClaims.delete(quest.id);
      resolve(confirmed);
      if (!confirmed) {
        queueMicrotask(() => {
          if (ui) renderAll();
        });
      }
    };
    const timer = setTimeout(() => finish(false), 17000);
    pendingClaims.set(quest.id, finish);

    const runDomFallback = () =>
      waitForClaimConfirmation(quest, createClaimContext(), 5000, 200);

    void sendRuntimeMessage<RuntimeResponse>({
      action: 'verifyClaim',
      questId: quest.id
    })
      .then((response) => {
        if (!response.success) {
          if (!isExtensionContextInvalidated(response.error)) {
            console.warn('[Discord Auto Quest] Could not verify claim:', response.error);
          }
          backgroundFailed = true;
        }
        return runDomFallback();
      })
      .catch((error: unknown) => {
        if (!isExtensionContextInvalidated(error)) {
          console.warn('[Discord Auto Quest] Could not verify claim:', error);
        }
        backgroundFailed = true;
        return runDomFallback();
      })
      .then((confirmed) => {
        if (confirmed) finish(true);
        else if (backgroundFailed) finish(false);
      });
  });
}

function markClaimed(quest: QuestRow): void {
  if (!ui || !onQuestPage()) return;
  const current = questStateCache.get(quest.id) ?? quest;
  questStateCache.set(quest.id, {
    ...current,
    progress: current.target,
    completed: true,
    claimed: true,
    failed: false,
    eta: null
  });
  renderAll();
  updateSummaryView();
}

function renderAll(): void {
  if (!ui) return;
  renderList(ui, [...questStateCache.values()], createRowContext());
}

function renderUpdate(quest: QuestRow): void {
  if (!ui) return;
  renderQuestUpdate(ui, quest, [...questStateCache.values()], createRowContext());
}

function updateSummaryView(): void {
  if (!ui) return;
  updateSummary(ui, [...questStateCache.values()], nextScanAt, Date.now(), t, diagnosticText);
}

function syncSummaryTimer(): void {
  if (!ui) {
    stopSummaryTimer();
    return;
  }

  const breakerActive =
    safetyState.breaker !== null && safetyState.breaker.until > Date.now();
  const needed = nextScanAt > Date.now() || cooldownUntil > Date.now() || breakerActive;
  if (needed && summaryTimer === null) {
    summaryTimer = setInterval(() => {
      refreshCooldownStatus();
      updateSummaryView();
      const stillBreaker =
        safetyState.breaker !== null && safetyState.breaker.until > Date.now();
      if (nextScanAt <= Date.now() && cooldownUntil <= Date.now() && !stillBreaker) {
        stopSummaryTimer();
      }
    }, 1000);
  } else if (!needed) {
    stopSummaryTimer();
  }
  updateSummaryView();
}

function applyChromeState(): void {
  if (!ui) return;
  runState = {
    ...runState,
    isRunning,
    busy: isStarting || isStopping || isSafetyBlocked() || needsForceReset
  };
  applyChrome(ui, runState, t);
}

function resetRunState(): void {
  clearStatusResetTimer();
  runState = { label: null, tone: 'idle', isRunning: false };
  applyChromeState();
}

function clearRunFlags(): void {
  isRunning = false;
  isStopping = false;
  isStarting = false;
}

function activeBreaker() {
  return isSafetyBreakerActive(safetyState, Date.now()) ? safetyState.breaker : null;
}

function activeCooldownUntil(): number {
  const until = Math.max(cooldownUntil, safetyState.cooldownUntil);
  return until > Date.now() ? until : 0;
}

function isSafetyBlocked(): boolean {
  return activeBreaker() !== null || activeCooldownUntil() > 0;
}

function showSafetyStatus(): void {
  const breaker = activeBreaker();
  if (breaker) {
    diagnosticText = breaker.code;
    cooldownUntil = 0;
    setStatus(t(DIAGNOSTIC_KEYS[breaker.code] ?? 'buttonError'), {
      tone: 'error',
      sticky: true
    });
    return;
  }
  const until = activeCooldownUntil();
  if (until > 0) {
    cooldownUntil = until;
    diagnosticText = 'E_RATE_LIMITED';
    const seconds = Math.max(1, Math.ceil((until - Date.now()) / 1000));
    setStatus(t('statusCooldown').replace('{time}', formatEta(seconds)), {
      tone: 'warn',
      sticky: true
    });
    return;
  }
  diagnosticText = null;
  cooldownUntil = 0;
}

function showBlockedSafety(): void {
  showSafetyStatus();
  syncSummaryTimer();
  applyChromeState();
}

function refreshCooldownStatus(): void {
  if (safetyState.breaker !== null && safetyState.breaker.until <= Date.now()) {
    safetyState = { ...safetyState, breaker: null };
    if (activeCooldownUntil() <= 0) {
      diagnosticText = null;
      if (!isRunning) resetRunState();
      return;
    }
  }
  if (activeBreaker() || activeCooldownUntil() > 0) {
    showSafetyStatus();
    return;
  }
  if (cooldownUntil > 0) {
    cooldownUntil = 0;
    if (diagnosticText === 'E_RATE_LIMITED') {
      diagnosticText = null;
      setStatus(t('statusCooldownDone'), { tone: 'wait', sticky: true });
    }
    applyChromeState();
  }
}

function applySafetyState(next: SafetyState): void {
  const wasBlocked = isSafetyBlocked();
  safetyState = normalizeSafetyState(next);
  const blocked = isSafetyBlocked();
  if (blocked) {
    if (isRunning || isStarting) {
      postToPage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL', data: null });
      clearRunFlags();
      clearStartWatchdog();
      stopLockRefresh();
      reportStatus('error');
    }
    nextScanAt = 0;
    cooldownUntil = activeCooldownUntil();
    showBlockedSafety();
    return;
  }
  cooldownUntil = 0;
  if (wasBlocked) {
    if (diagnosticText === 'E_RATE_LIMITED') {
      diagnosticText = null;
      setStatus(t('statusCooldownDone'), { tone: 'wait', sticky: true });
    } else {
      diagnosticText = null;
      resetRunState();
    }
  } else if (diagnosticText === 'E_RATE_LIMITED') {
    diagnosticText = null;
  }
  applyChromeState();
}

async function refreshSafetyState(): Promise<SafetyState> {
  if (extensionInvalidated || typeof chrome === 'undefined' || !chrome.runtime?.id) {
    return safetyState;
  }
  try {
    const response = await sendRuntimeMessage<RuntimeResponse>({ action: 'getSafetyState' });
    if (response.success && response.safety) {
      applySafetyState(response.safety);
      return response.safety;
    }
  } catch (error) {
    if (!isExtensionContextInvalidated(error)) {
      console.warn('[Discord Auto Quest] Could not read safety state:', error);
    }
  }
  return safetyState;
}

function recordRateLimit(until: number, retries: number, message: string): void {
  cooldownUntil = Math.max(cooldownUntil, until);
  diagnosticText = 'E_RATE_LIMITED';
  safetyState = {
    ...safetyState,
    cooldownUntil: Math.max(safetyState.cooldownUntil, until),
    blockAutoStart: true
  };
  if (extensionInvalidated || typeof chrome === 'undefined' || !chrome.runtime?.id) return;
  void sendRuntimeMessage<RuntimeResponse>({
    action: 'reportRateLimit',
    until,
    retries,
    message
  })
    .then((response) => {
      if (response.success && response.safety) applySafetyState(response.safety);
    })
    .catch((error: unknown) => {
      if (!isExtensionContextInvalidated(error)) {
        console.warn('[Discord Auto Quest] Could not persist rate limit state:', error);
      }
    });
}

function recordBreaker(code: DiagnosticCode, message: string): void {
  const now = Date.now();
  safetyState = {
    ...safetyState,
    breaker: { code, message, until: now + BREAKER_TTL_MS, at: now },
    blockAutoStart: true
  };
  if (extensionInvalidated || typeof chrome === 'undefined' || !chrome.runtime?.id) return;
  void sendRuntimeMessage<RuntimeResponse>({ action: 'tripBreaker', code, message })
    .then((response) => {
      if (response.success && response.safety) applySafetyState(response.safety);
    })
    .catch((error: unknown) => {
      if (!isExtensionContextInvalidated(error)) {
        console.warn('[Discord Auto Quest] Could not persist circuit breaker:', error);
      }
    });
}

function setStatus(
  message: string,
  options: { tone?: ChromeTone; sticky?: boolean } = {}
): void {
  clearStatusResetTimer();
  runState = { label: message, tone: options.tone ?? 'idle', isRunning };
  applyChromeState();

  if (options.sticky) return;

  const timer = setTimeout(() => {
    timers.delete(timer);
    if (statusResetTimer === timer) statusResetTimer = null;
    runState = { label: null, tone: 'idle', isRunning };
    applyChromeState();
  }, STATUS_RESET_MS);
  statusResetTimer = timer;
  timers.add(timer);
}

function togglePanel(): void {
  isPanelExpanded = !isPanelExpanded;
  if (!ui) return;
  ui.panel.classList.toggle('is-open', isPanelExpanded);
}

function loadSettings(): Promise<Settings> {
  return new Promise((resolve) => {
    if (extensionInvalidated) {
      resolve({ ...DEFAULT_SETTINGS });
      return;
    }
    try {
      chrome.storage.local.get(SETTINGS_STORAGE_KEY, (items) => {
        const error = chrome.runtime.lastError;
        if (error) {
          if (!isExtensionContextInvalidated(error)) {
            console.warn('[Discord Auto Quest] Could not read settings:', error.message);
          }
          resolve({ ...DEFAULT_SETTINGS });
          return;
        }
        const stored = (items as Record<string, unknown>)[SETTINGS_STORAGE_KEY];
        resolve(normalizeSettings(stored));
      });
    } catch (error) {
      if (!isExtensionContextInvalidated(error)) {
        console.warn('[Discord Auto Quest] Could not read settings:', error);
      }
      resolve({ ...DEFAULT_SETTINGS });
    }
  });
}

function sendRuntimeMessage<T extends RuntimeResponse>(message: RuntimeRequest): Promise<T> {
  return new Promise((resolve, reject) => {
    try {
      chrome.runtime.sendMessage(message, (response: unknown) => {
        const error = chrome.runtime.lastError;
        if (error) {
          reject(new Error(error.message ?? 'Runtime error'));
          return;
        }
        resolve(response as T);
      });
    } catch (error) {
      reject(error instanceof Error ? error : new Error(String(error)));
    }
  });
}

function reportStatus(state: 'running' | 'waiting' | 'done' | 'error' | 'idle'): void {
  lastReportedState = state;
  if (extensionInvalidated || typeof chrome === 'undefined' || !chrome.runtime?.id) {
    stopLockRefresh();
    return;
  }
  if (state === 'running' || state === 'waiting') {
    if (lockRefreshTimer === null) {
      lockRefreshTimer = setInterval(() => {
        if (lastReportedState) reportStatus(lastReportedState);
      }, 30_000);
    }
  } else {
    stopLockRefresh();
  }
  void sendRuntimeMessage<RuntimeResponse>({ action: 'status', state })
    .then((response) => {
      if (!response.success && !isExtensionContextInvalidated(response.error)) {
        console.warn('[Discord Auto Quest] Could not report status:', response.error);
      } else if (!response.success) {
        stopLockRefresh();
      }
    })
    .catch((error: unknown) => {
      if (isExtensionContextInvalidated(error)) {
        stopLockRefresh();
        return;
      }
      console.warn('[Discord Auto Quest] Could not report status:', error);
    });
}

function startWatchdog(): void {
  clearStartWatchdog();
  startWatchdogTimer = setTimeout(() => {
    startWatchdogTimer = null;
    if (!isRunning) return;
    clearRunFlags();
    needsForceReset = true;
    nextScanAt = 0;
    diagnosticText = 'E_NO_RESPONSE';
    stopLockRefresh();
    reportStatus('error');
    setStatus(t('statusNoResponse'), { tone: 'error', sticky: true });
    applyChromeState();
  }, 8000);
}

async function toggleRun(): Promise<void> {
  if (isStarting || isStopping) return;
  clearAutoStartTimer();
  if (needsForceReset) {
    setStatus(t('statusNoResponse'), { tone: 'error', sticky: true });
    applyChromeState();
    return;
  }
  if (isRunning) {
    isStopping = true;
    clearStartWatchdog();
    postToPage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL', data: null });
    applyChromeState();
    setStatus(t('buttonStopping'), { tone: 'wait', sticky: true });
    return;
  }

  if (extensionInvalidated || typeof chrome === 'undefined' || !chrome.runtime?.id) {
    setStatus(t('buttonExtensionError'), { tone: 'error' });
    return;
  }

  const abortStart = (notifyPage: boolean): void => {
    if (notifyPage) postToPage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL', data: null });
    clearRunFlags();
    resetRunState();
  };

  isStarting = true;
  applyChromeState();

  try {
    await refreshSafetyState();
    if (isSafetyBlocked()) {
      isStarting = false;
      showBlockedSafety();
      return;
    }
    if (!onQuestPage()) {
      abortStart(true);
      return;
    }
    if (!isPanelExpanded) togglePanel();
    isRunning = true;
    isStopping = false;
    diagnosticText = null;
    cooldownUntil = 0;
    nextScanAt = 0;
    setStatus(t('buttonStarting'), { tone: 'live', sticky: true });

    const ack = await sendRuntimeMessage<RuntimeResponse>({ action: 'ackManualStart' });
    if (ack.success && ack.safety) applySafetyState(ack.safety);
    if (isSafetyBlocked()) {
      isRunning = false;
      isStarting = false;
      showSafetyStatus();
      applyChromeState();
      return;
    }
    if (!onQuestPage()) {
      abortStart(true);
      return;
    }
    const settings = await loadSettings();
    if (!onQuestPage()) {
      abortStart(true);
      return;
    }
    const response = await sendRuntimeMessage<RuntimeResponse>({ action: 'executeQuestCode' });
    if (!onQuestPage()) {
      abortStart(response.success);
      return;
    }
    if (!response.success) {
      console.error('[Discord Auto Quest] Injection failed:', response.error);
      clearRunFlags();
      reportStatus('error');
      setStatus(t('buttonError'), { tone: 'error' });
      return;
    }

    postToPage({
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_START',
      data: { settings }
    });
    isStarting = false;

    if (isStopping) {
      postToPage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL', data: null });
      applyChromeState();
      setStatus(t('buttonStopping'), { tone: 'wait', sticky: true });
      return;
    }

    reportStatus('running');
    setStatus(t('buttonRunning'), { tone: 'live', sticky: true });
    startWatchdog();
  } catch (error) {
    if (isExtensionContextInvalidated(error)) {
      clearRunFlags();
      resetRunState();
      setStatus(t('buttonExtensionError'), { tone: 'error' });
      return;
    }
    console.error('[Discord Auto Quest] Injection failed:', error);
    clearRunFlags();
    reportStatus('error');
    setStatus(t('buttonError'), { tone: 'error' });
  }
}

function onPageMessage(event: MessageEvent): void {
  if (event.source !== window) return;
  const message = parseEngineToPanelMessage(event.data);
  if (!message) return;
  if (isRunning) clearStartWatchdog();

  switch (message.type) {
    case 'QUEST_STARTED': {
      clearStartWatchdog();
      break;
    }
    case 'QUEST_PHASE': {
      if (isSafetyBlocked()) break;
      nextScanAt = 0;
      diagnosticText = null;
      syncSummaryTimer();
      reportStatus('running');
      if (message.data.phase === 'scanning') {
        setStatus(t('statusScanning'), { tone: 'live', sticky: true });
      } else {
        setStatus(t('buttonRunning'), { tone: 'live', sticky: true });
      }
      break;
    }
    case 'QUEST_LIST': {
      const rows = message.data.map((quest) => {
        const cached = questStateCache.get(quest.id);
        return cached?.claimed && !quest.claimed
          ? { ...quest, claimed: true, completed: true }
          : quest;
      });
      const unchanged =
        rows.length === questStateCache.size &&
        rows.every((quest) => {
          const cached = questStateCache.get(quest.id);
          return cached !== undefined && JSON.stringify(cached) === JSON.stringify(quest);
        });
      questStateCache.clear();
      for (const quest of rows) questStateCache.set(quest.id, quest);
      if (!unchanged) renderAll();
      updateSummaryView();
      break;
    }
    case 'QUEST_UPDATE': {
      const previous = questStateCache.get(message.data.id);
      const quest =
        previous?.claimed && !message.data.claimed
          ? { ...message.data, claimed: true, completed: true }
          : message.data;
      const priorityChanged =
        previous === undefined ||
        questPriority(previous) !== questPriority(quest);
      questStateCache.set(quest.id, quest);
      if (priorityChanged) renderAll();
      else renderUpdate(quest);
      updateSummaryView();
      break;
    }
    case 'QUEST_CLAIM_STATUS': {
      const finish = pendingClaims.get(message.data.questId);
      if (finish) finish(message.data.claimed);
      break;
    }
    case 'QUEST_IDLE': {
      if (isSafetyBlocked()) break;
      nextScanAt = message.data.nextScanAt;
      diagnosticText = null;
      cooldownUntil = 0;
      syncSummaryTimer();
      reportStatus('waiting');
      const hadFailures = message.data.failures > 0;
      setStatus(t('statusWaiting'), { tone: hadFailures ? 'warn' : 'wait', sticky: true });
      break;
    }
    case 'QUEST_DONE': {
      clearStartWatchdog();
      clearRunFlags();
      nextScanAt = 0;
      syncSummaryTimer();
      if (isSafetyBlocked()) {
        showSafetyStatus();
        applyChromeState();
        break;
      }
      diagnosticText = null;
      reportStatus('done');
      setStatus(statusText(message.data.status, countOf(message)), { tone: 'live' });
      break;
    }
    case 'QUEST_ERROR': {
      clearStartWatchdog();
      clearRunFlags();
      nextScanAt = 0;
      reportStatus('error');
      const data = message.data;
      if (data.status === 'RATE_LIMITED') {
        recordRateLimit(data.until, data.retries, data.message);
        cooldownUntil = data.until;
        diagnosticText = data.code ?? 'E_RATE_LIMITED';
        showBlockedSafety();
      } else if (data.status === 'CIRCUIT_OPEN') {
        recordBreaker(data.code ?? 'E_FORBIDDEN', data.message);
        showBlockedSafety();
      } else if (data.status === 'SUSPENDED') {
        recordBreaker(data.code ?? 'E_QUEST_RESTRICTED', data.message);
        showBlockedSafety();
      } else if (data.status === 'FAILED') {
        const code = data.code ?? 'E_UNKNOWN';
        diagnosticText = code;
        if (code === 'E_NETWORK_TIMEOUT') {
          recordBreaker(code, data.message);
          showSafetyStatus();
        } else {
          const key = DIAGNOSTIC_KEYS[code];
          setStatus(key ? t(key) : t('buttonError'), { tone: 'error', sticky: true });
        }
        syncSummaryTimer();
        applyChromeState();
      } else {
        syncSummaryTimer();
        setStatus(statusText(data.status, countOf(message)), { tone: 'error' });
        applyChromeState();
      }
      break;
    }
    default:
      break;
  }
}

function resetLocalRunState(): void {
  clearAllTimers();
  for (const finish of [...pendingClaims.values()]) finish(false);
  pendingClaims.clear();
  postToPage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL', data: null });
  clearRunFlags();
  needsForceReset = false;
  nextScanAt = 0;
  cooldownUntil = 0;
  diagnosticText = null;
  lastReportedState = null;
  questStateCache.clear();
  runState = { label: null, tone: 'idle', isRunning: false };
  renderAll();
  syncSummaryTimer();
  applyChromeState();
}

async function forceReset(): Promise<void> {
  resetLocalRunState();
  if (extensionInvalidated || typeof chrome === 'undefined' || !chrome.runtime?.id) return;
  try {
    const response = await sendRuntimeMessage<RuntimeResponse>({ action: 'forceReset' });
    if (response.success && response.safety) {
      applySafetyState(response.safety);
    } else {
      await refreshSafetyState();
    }
  } catch (error) {
    if (!isExtensionContextInvalidated(error)) {
      console.warn('[Discord Auto Quest] Force reset failed:', error);
    }
    await refreshSafetyState();
  }
}

function teardownWidget(): void {
  const wasActive = isRunning || isStarting;
  if (wasActive) {
    postToPage({ prefix: PAGE_MESSAGE_PREFIX, type: 'QUEST_CANCEL', data: null });
    clearRunFlags();
    lastReportedState = null;
    reportStatus('idle');
  }
  if (ui) {
    ui.host.remove();
    ui = null;
  }
  clearAllTimers();
  for (const finish of [...pendingClaims.values()]) finish(false);
  if (!isRunning) {
    runState = { label: null, tone: 'idle', isRunning: false };
  }
  observer?.stop();
  stopLocaleWatch();
  questStateCache.clear();
  nextScanAt = 0;
}

function syncWidget(): void {
  if (!onQuestPage()) {
    teardownWidget();
    return;
  }
  if (ui && ui.host.isConnected) return;

  activeLocale = currentLocale();
  publishLocale(activeLocale);
  ui = mountPanel(document, {
    onTogglePanel: togglePanel,
    onToggleRun: () => {
      void toggleRun();
    },
    onForceReset: () => {
      void forceReset();
    },
    t
  });
  if (!ui) return;

  ui.panel.classList.toggle('is-open', isPanelExpanded);
  renderAll();
  syncSummaryTimer();
  applyChromeState();
  observer?.start();
  startLocaleWatch();
  void refreshSafetyState();
}

function stopLocaleWatch(): void {
  if (localeTimer === null) return;
  clearInterval(localeTimer);
  localeTimer = null;
}

function startLocaleWatch(): void {
  if (localeTimer !== null) return;
  const timer = setInterval(() => {
    if (!onQuestPage() || !ui) {
      stopLocaleWatch();
      return;
    }
    const next = currentLocale();
    if (next === activeLocale) return;
    activeLocale = next;
    publishLocale(next);
    remountForLocale();
  }, 1000);
  (timer as unknown as { unref?: () => void }).unref?.();
  localeTimer = timer;
}

function relabelStatus(): void {
  if (!ui) return;
  if (activeBreaker() || activeCooldownUntil() > 0) {
    showSafetyStatus();
    applyChromeState();
    return;
  }
  if (isStarting) runState = { ...runState, label: t('buttonStarting') };
  else if (isStopping) runState = { ...runState, label: t('buttonStopping') };
  else if (isRunning) runState = { ...runState, label: t('buttonRunning') };
  else if (needsForceReset) runState = { ...runState, label: t('statusNoResponse'), tone: 'error' };
  else if (nextScanAt > Date.now()) {
    runState = { ...runState, label: t('statusWaiting'), tone: 'wait' };
  } else if (diagnosticText) {
    const key = DIAGNOSTIC_KEYS[diagnosticText];
    runState = { ...runState, label: key ? t(key) : t('buttonError') };
  } else {
    runState = { ...runState, label: null, tone: 'idle' };
  }
  applyChromeState();
}

function remountForLocale(): void {
  if (!ui) return;
  const wasOpen = ui.panel.classList.contains('is-open');
  ui.host.remove();
  ui = null;
  isPanelExpanded = wasOpen;
  syncWidget();
  relabelStatus();
}

async function maybeAutoStart(): Promise<void> {
  if (!onQuestPage() || isRunning || isStarting || needsForceReset) return;
  const path = window.location.pathname;
  if (autoStartedFor === path) return;

  const safety = await refreshSafetyState();
  if (isSafetyBlocked() || safety.blockAutoStart || !onQuestPage() || isRunning || autoStartedFor === path) {
    if (isSafetyBlocked()) {
      showBlockedSafety();
    }
    return;
  }
  const settings = await loadSettings();
  if (!settings.autoStart || !onQuestPage() || isRunning || isStarting || autoStartedFor === path) return;

  autoStartedFor = path;
  if (autoStartTimer !== null) {
    clearTimeout(autoStartTimer);
    timers.delete(autoStartTimer);
    autoStartTimer = null;
  }

  const timer = setTimeout(() => {
    timers.delete(timer);
    if (autoStartTimer === timer) autoStartTimer = null;
    if (!ui || isRunning || isStarting || !onQuestPage()) {
      autoStartedFor = null;
      return;
    }
    if (settings.logLevel === 'info') console.info('[Discord Auto Quest] Auto-starting quest run...');
    void toggleRun();
  }, AUTO_START_DELAY_MS);
  autoStartTimer = timer;
  timers.add(timer);
}

function handleLocationChange(): void {
  if (!onQuestPage()) {
    teardownWidget();
    autoStartedFor = null;
    return;
  }
  syncWidget();
  void maybeAutoStart();
}

function onRuntimeMessage(
  message: unknown,
  sender: chrome.runtime.MessageSender,
  sendResponse: (response?: unknown) => void
): boolean {
  if (sender.id && chrome.runtime.id && sender.id !== chrome.runtime.id) return false;
  const parsed = parsePanelControlMessage(message);
  if (!parsed) return false;

  if (parsed.type === 'PANEL_PING') {
    sendResponse({ ok: true });
    return false;
  }

  if (parsed.type === 'FORCE_RESET') {
    resetLocalRunState();
    void refreshSafetyState();
    return false;
  }

  if (parsed.type === 'SAFETY_STATE') {
    applySafetyState(parsed.state);
    return false;
  }

  if (!parsed.onQuestPage || !onQuestPage()) {
    teardownWidget();
    autoStartedFor = null;
    return false;
  }

  syncWidget();
  void maybeAutoStart();
  return false;
}

function init(): void {
  syncWidget();
  void maybeAutoStart();
}

observer = new BodyChildObserver(document, () => {
    if (!onQuestPage()) return;
    if (ui && ui.host.isConnected) return;
    syncWidget();
  });

window.addEventListener('popstate', handleLocationChange);
window.addEventListener('hashchange', handleLocationChange);
window.addEventListener('message', onPageMessage);
chrome.runtime.onMessage.addListener(onRuntimeMessage);

if (document.body) init();
else document.addEventListener('DOMContentLoaded', init, { once: true });
