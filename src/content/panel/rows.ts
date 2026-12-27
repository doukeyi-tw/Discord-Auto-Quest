import type { QuestRow } from '../../shared/protocol.ts';
import {
  CLAIM_FLASH_MS,
  isClaimConfirmed,
  pressClaimButton,
  waitForClaimConfirmation,
  type ClaimContext
} from './claim.ts';
import { formatEta, skipReasonText, type Translate } from './format.ts';

type RowView =
  | { kind: 'skipped'; unsupported: boolean }
  | { kind: 'ineligible'; regionLocked: boolean }
  | { kind: 'enrolling' }
  | { kind: 'failed' }
  | { kind: 'claimed' }
  | { kind: 'claimable' }
  | { kind: 'progress' };

export interface RowContext {
  document: Document;
  t: Translate;
  claim: ClaimContext;
  scheduleTimeout(callback: () => void, ms: number): void;
  onClaimed?(quest: QuestRow): void;
  verifyClaim?(quest: QuestRow): Promise<boolean>;
  isClaimPending?(questId: string): boolean;
}

export function rowStateOf(quest: QuestRow): RowView {
  if (quest.skipped) {
    return {
      kind: 'skipped',
      unsupported: String(quest.reason ?? '').startsWith('unsupported:')
    };
  }
  if (quest.ineligible) {
    return { kind: 'ineligible', regionLocked: Boolean(quest.regionLocked) };
  }
  if (quest.enrolling) return { kind: 'enrolling' };
  if (quest.failed) return { kind: 'failed' };
  if (quest.claimed) return { kind: 'claimed' };
  if (quest.completed) return { kind: 'claimable' };
  return { kind: 'progress' };
}

export function questDone(quest: QuestRow): boolean {
  return Boolean(quest.claimed || quest.completed);
}

export function questPriority(quest: QuestRow): number {
  if (quest.claimed) return 2;
  if (quest.completed) return 0;
  if (quest.skipped || quest.ineligible) return 3;
  return 1;
}

export function sortQuestRows(quests: QuestRow[]): QuestRow[] {
  return quests
    .map((quest, index) => ({ quest, index }))
    .sort((a, b) => questPriority(a.quest) - questPriority(b.quest) || a.index - b.index)
    .map((entry) => entry.quest);
}

function buildClaimButton(
  row: HTMLElement,
  quest: QuestRow,
  context: RowContext
): HTMLButtonElement {
  const label = context.t('progressClaimManual');
  const title = context.t('reasonClaimManual');
  row.title = title;

  const button = context.document.createElement('button');
  button.type = 'button';
  button.className = 'claim is-manual';
  let flashToken = 0;

  const flash = (text: string, hint: string) => {
    const token = ++flashToken;
    row.title = hint;
    button.classList.add('is-retry');
    button.textContent = text;
    context.scheduleTimeout(() => {
      if (token !== flashToken || button.disabled) return;
      button.classList.remove('is-retry');
      button.textContent = label;
      row.title = title;
    }, CLAIM_FLASH_MS);
  };

  if (context.isClaimPending?.(quest.id)) {
    button.disabled = true;
    button.classList.add('is-checking');
    button.textContent = context.t('progressClaimChecking');
    row.title = context.t('progressClaimChecking');
  } else {
    button.textContent = label;
  }

  button.addEventListener('click', () => {
    if (button.disabled) return;
    const press = pressClaimButton(quest, context.claim);
    if (press.ok) {
      flashToken += 1;
      button.disabled = true;
      button.classList.add('is-checking');
      button.textContent = context.t('progressClaimChecking');
      row.title = context.t('progressClaimChecking');
      const confirmation = context.verifyClaim
        ? context.verifyClaim(quest).catch(() => false)
        : waitForClaimConfirmation(quest, context.claim);
      void confirmation.then((confirmed) => {
        if (confirmed || isClaimConfirmed(quest, context.claim)) {
          if (context.onClaimed) {
            context.onClaimed(quest);
          } else {
            button.disabled = true;
            button.classList.remove('is-checking');
            button.textContent = context.t('progressClaimed');
          }
          return;
        }
        button.disabled = false;
        button.classList.remove('is-checking');
        button.textContent = label;
        row.title = title;
        flash(context.t('progressClaimUnconfirmed'), context.t('progressClaimUnconfirmed'));
      });
      return;
    }

    if (press.reason === 'no-card') {
      flash(context.t('progressClaimMissing'), context.t('reasonClaimMissing'));
      return;
    }
    if (isClaimConfirmed(quest, context.claim)) {
      if (context.onClaimed) {
        context.onClaimed(quest);
      } else {
        button.disabled = true;
        button.textContent = context.t('progressClaimed');
      }
      return;
    }
    if (press.reason === 'disabled') {
      flash(context.t('progressClaimDisabled'), context.t('reasonClaimDisabled'));
      return;
    }
    flash(context.t('progressClaimNoButton'), context.t('reasonClaimNoButton'));
  });

  return button;
}

export function paintRow(row: HTMLElement, quest: QuestRow, context: RowContext): void {
  const state = row.querySelector<HTMLElement>('.state');
  const rail = row.querySelector<HTMLElement>('.rail');
  if (!state || !rail) return;
  const fill = rail.querySelector<HTMLElement>('i');
  if (!fill) return;

  state.textContent = '';
  row.classList.remove('is-muted', 'is-bad');
  row.title = '';
  rail.style.display = 'none';

  const flat = (text: string, color?: string) => {
    const span = context.document.createElement('span');
    span.textContent = text;
    if (color) span.style.color = color;
    state.appendChild(span);
  };

  const view = rowStateOf(quest);

  if (view.kind === 'skipped') {
    flat(
      context.t(view.unsupported ? 'progressUnsupported' : 'progressSkipped'),
      'var(--text-3)'
    );
    row.classList.add('is-muted');
    row.title = skipReasonText(quest.reason, context.t);
    return;
  }

  if (view.kind === 'ineligible') {
    const reasonText = skipReasonText(quest.reason, context.t);
    flat(
      view.regionLocked ? context.t('progressLocked') : reasonText || context.t('progressLocked'),
      'var(--warn)'
    );
    row.title = view.regionLocked
      ? `${context.t('reasonRegionLocked')} (${quest.reason ?? ''})`.trim()
      : reasonText || context.t('reasonNotAccepted');
    return;
  }

  if (view.kind === 'enrolling') {
    flat(context.t('progressEnrolling'));
    row.classList.add('is-muted');
    return;
  }

  if (view.kind === 'failed') {
    flat(context.t('progressFailed'), 'var(--danger)');
    row.classList.add('is-bad');
    return;
  }

  if (view.kind === 'claimed') {
    flat(context.t('progressClaimed'), 'var(--ok)');
    row.classList.add('is-muted');
    return;
  }

  if (view.kind === 'claimable') {
    state.appendChild(buildClaimButton(row, quest, context));
    return;
  }

  const percent =
    quest.target > 0 ? Math.min(100, (quest.progress / quest.target) * 100) : 0;
  rail.style.display = 'block';
  fill.style.width = `${percent}%`;

  const eta = formatEta(quest.eta);
  flat(eta ? `${quest.progress}/${quest.target} · ${eta}` : `${quest.progress}/${quest.target}`);
}

export function buildQuestRow(quest: QuestRow, context: RowContext): HTMLElement {
  const doc = context.document;
  const row = doc.createElement('div');
  row.className = 'quest';
  row.dataset.questId = quest.id;

  const top = doc.createElement('div');
  top.className = 'top';

  const name = doc.createElement('div');
  name.className = 'name';
  name.title = quest.name ?? '';
  name.textContent = quest.name ?? context.t('unknownQuest');

  const state = doc.createElement('div');
  state.className = 'state';

  top.append(name, state);

  const rail = doc.createElement('div');
  rail.className = 'rail';
  rail.appendChild(doc.createElement('i'));

  row.append(top, rail);
  paintRow(row, quest, context);
  return row;
}
