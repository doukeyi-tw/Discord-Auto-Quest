import { normalizeQuestName } from './format.ts';

interface ClaimQuest {
  id: string;
  name: string;
}

interface ClaimButtonHit {
  button: HTMLElement | null;
  disabled: boolean;
}

interface ClaimStartHit {
  card: HTMLElement;
  button: HTMLElement | null;
  disabled: boolean;
}

export interface ClaimContext {
  document: Document;
  host: HTMLElement | null;
  highlight(card: HTMLElement): void;
}

interface ClaimPressResult {
  ok: boolean;
  reason?: 'no-card' | 'disabled' | 'no-button';
}

const CLAIM_LABEL_HINTS = ['領取', '领取', 'claim'];
const CLAIMED_TEXT_HINTS = ['已領取', '已领取', '已於', '已于', 'claimed'];
const SHOW_TEXT_NODES = typeof NodeFilter !== 'undefined' ? NodeFilter.SHOW_TEXT : 4;
const CLAIM_CONFIRM_POLL_MS = 250;
const CLAIM_CONFIRM_TIMEOUT_MS = 5000;
export const CLAIM_FLASH_MS = 2600;

export function escapeCssValue(value: string): string {
  if (typeof CSS !== 'undefined' && typeof CSS.escape === 'function') {
    return CSS.escape(value);
  }
  return value.replace(/["\\]/g, '\\$&');
}

export function claimButtonIn(node: Element): ClaimButtonHit {
  let disabled = false;

  for (const button of node.querySelectorAll<HTMLElement>('button, [role="button"]')) {
    const label = (button.textContent ?? '').trim().toLowerCase();
    if (!label || !CLAIM_LABEL_HINTS.some((hint) => label.includes(hint))) continue;

    const isDisabled =
      (button as HTMLButtonElement).disabled === true ||
      button.getAttribute('aria-disabled') === 'true';
    if (isDisabled) {
      disabled = true;
      continue;
    }

    return { button, disabled: false };
  }

  return { button: null, disabled };
}

function climbToClaim(start: Element, doc: Document): ClaimStartHit | null {
  let node: Element | null = start;

  for (let depth = 0; node && node !== doc.body && depth < 12; depth++) {
    const hit = claimButtonIn(node);
    if (hit.button) return { card: node as HTMLElement, button: hit.button, disabled: false };
    if (hit.disabled) return { card: node as HTMLElement, button: null, disabled: true };
    node = node.parentElement;
  }

  return null;
}

export function claimStarts(quest: ClaimQuest, context: ClaimContext): Element[] {
  const starts: Element[] = [];
  const id = String(quest.id ?? '');
  const doc = context.document;

  if (id) {
    try {
      const byId = doc.querySelector(
        `[data-quest-id="${escapeCssValue(id)}"], a[href*="${escapeCssValue(id)}"]`
      );
      if (byId) starts.push(byId);
    } catch {
      starts.length = 0;
    }
  }

  const targetName = normalizeQuestName(quest.name);
  const body = doc.body;
  if (targetName && body) {
    const walker = doc.createTreeWalker(body, SHOW_TEXT_NODES);
    let exact: Element | null = null;
    let loose: Element | null = null;

    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const parent = node.parentElement;
      if (!parent || context.host?.contains(parent)) continue;

      const normalized = normalizeQuestName(node.nodeValue ?? node.textContent);
      if (!normalized || !normalized.includes(targetName)) continue;

      if (normalized === targetName) {
        exact = parent;
        break;
      }
      if (!loose) loose = parent;
    }

    if (exact) starts.push(exact);
    if (loose) starts.push(loose);
  }

  return starts;
}

export function pressClaimButton(
  quest: ClaimQuest,
  context: ClaimContext
): ClaimPressResult {
  const starts = claimStarts(quest, context);
  if (starts.length === 0) return { ok: false, reason: 'no-card' };

  let sawDisabled = false;

  for (const start of starts) {
    const hit = climbToClaim(start, context.document);
    if (!hit) continue;
    if (!hit.button) {
      sawDisabled = sawDisabled || hit.disabled;
      continue;
    }
    context.highlight(hit.card);
    hit.button.click();
    return { ok: true };
  }

  return { ok: false, reason: sawDisabled ? 'disabled' : 'no-button' };
}

function cardShowsClaimed(node: Element): boolean {
  if (claimButtonIn(node).button) return false;
  const text = (node.textContent ?? '').toLowerCase();
  return CLAIMED_TEXT_HINTS.some((hint) => text.includes(hint));
}

export function isClaimConfirmed(quest: ClaimQuest, context: ClaimContext): boolean {
  for (const start of claimStarts(quest, context)) {
    let node: Element | null = start;
    for (let depth = 0; node && node !== context.document.body && depth < 12; depth++) {
      if (cardShowsClaimed(node)) return true;
      node = node.parentElement;
    }
  }
  return false;
}

export function waitForClaimConfirmation(
  quest: ClaimQuest,
  context: ClaimContext,
  timeoutMs = CLAIM_CONFIRM_TIMEOUT_MS,
  pollMs = CLAIM_CONFIRM_POLL_MS
): Promise<boolean> {
  return new Promise((resolve) => {
    const deadline = Date.now() + timeoutMs;
    const check = () => {
      if (isClaimConfirmed(quest, context)) {
        resolve(true);
        return;
      }
      if (Date.now() >= deadline) {
        resolve(false);
        return;
      }
      setTimeout(check, pollMs);
    };
    setTimeout(check, pollMs);
  });
}
