interface ClaimStatus {
  found: boolean;
  claimed: boolean;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && (typeof value === 'object' || typeof value === 'function');
}

export function isQuestStore(value: unknown): boolean {
  if (!isRecord(value)) return false;
  try {
    if (typeof value.getQuest === 'function' || typeof value.getQuests === 'function') {
      return true;
    }
    const collection = value.quests;
    return collection instanceof Map || Array.isArray(collection) || isRecord(collection);
  } catch {
    return false;
  }
}

function readFromCollection(store: Record<string, unknown>, questId: string): unknown {
  try {
    let collection = store.quests;
    if (
      (collection === undefined || collection === null) &&
      typeof store.getQuests === 'function'
    ) {
      collection = (store.getQuests as () => unknown).call(store);
    }
    if (collection instanceof Map) return collection.get(questId) ?? null;
    if (Array.isArray(collection)) {
      return (
        collection.find((item) => {
          if (!isRecord(item)) return false;
          if (item.id === questId) return true;
          return isRecord(item.quest) && item.quest.id === questId;
        }) ?? null
      );
    }
    if (isRecord(collection)) return collection[questId] ?? null;
  } catch {
    return null;
  }
  return null;
}

async function findQuest(store: unknown, questId: string): Promise<unknown> {
  if (!isRecord(store)) return null;
  try {
    if (typeof store.getQuest === 'function') {
      const value = (store.getQuest as (id: string) => unknown).call(store, questId);
      const resolved =
        isRecord(value) && typeof value.then === 'function' ? await value : value;
      if (resolved !== null && resolved !== undefined) return resolved;
    }
  } catch {
    return readFromCollection(store, questId);
  }
  return readFromCollection(store, questId);
}

function isClaimed(quest: unknown): boolean {
  if (!isRecord(quest)) return false;
  const records = isRecord(quest.quest) ? [quest, quest.quest] : [quest];
  for (const record of records) {
    const status = record.userStatus ?? record.user_status;
    const sources = isRecord(status) ? [status, record] : [record];
    for (const source of sources) {
      const value = source.claimedAt ?? source.claimed_at;
      if (typeof value === 'string' && value.length > 0) return true;
      if (typeof value === 'number' && Number.isFinite(value) && value > 0) return true;
    }
  }
  return false;
}

export async function readClaimedStatus(store: unknown, questId: string): Promise<ClaimStatus> {
  const quest = await findQuest(store, questId);
  if (quest === null || quest === undefined) return { found: false, claimed: false };
  return { found: true, claimed: isClaimed(quest) };
}
