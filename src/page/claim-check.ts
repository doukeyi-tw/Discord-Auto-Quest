import { PAGE_MESSAGE_PREFIX } from '../shared/protocol.ts';
import { isQuestStore, readClaimedStatus } from './claim-status.ts';
import { findModules } from './discord/stores.ts';
import { waitForWebpack } from './discord/webpack.ts';

const CLAIM_CHECK_TIMEOUT_MS = 14000;
const CLAIM_CHECK_POLL_MS = 250;

function postStatus(questId: string, found: boolean, claimed: boolean): void {
  if (!questId) return;
  window.postMessage(
    {
      prefix: PAGE_MESSAGE_PREFIX,
      type: 'QUEST_CLAIM_STATUS',
      data: { questId, found, claimed }
    },
    window.location.origin
  );
}

async function main(): Promise<void> {
  const questId = document.documentElement.dataset.discordAutoQuestClaim ?? '';
  delete document.documentElement.dataset.discordAutoQuestClaim;
  if (!questId) return;

  const deadline = Date.now() + CLAIM_CHECK_TIMEOUT_MS;
  try {
    const runtime = await waitForWebpack({
      sleep: (ms) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
      warn: (...args: unknown[]) => console.warn('[Discord Auto Quest]', ...args),
      isCancelled: () => Date.now() >= deadline
    });
    const { values } = findModules(runtime, { QuestsStore: isQuestStore });
    const store = values.QuestsStore;
    if (!store) {
      postStatus(questId, false, false);
      return;
    }

    while (Date.now() < deadline) {
      const status = await readClaimedStatus(store, questId);
      if (status.claimed) {
        postStatus(questId, true, true);
        return;
      }
      const remaining = deadline - Date.now();
      if (remaining <= 0) break;
      await new Promise<void>((resolve) =>
        setTimeout(resolve, Math.min(CLAIM_CHECK_POLL_MS, remaining))
      );
    }
    const status = await readClaimedStatus(store, questId);
    postStatus(questId, status.found, status.claimed);
  } catch {
    postStatus(questId, false, false);
  }
}

void main();
