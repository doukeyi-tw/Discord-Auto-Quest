export interface QuestApplication {
  id: string;
  name: string | null;
}

export interface QuestTask {
  key: string;
  type: string;
  target: number;
  applications: QuestApplication[];
  eventName: string | null;
  title: string | null;
  description: string | null;
}

export interface QuestConfig {
  tasks: QuestTask[];
  joinOperator: 'and' | 'or';
  expiresAt: string | null;
  questName: string | null;
  application: QuestApplication | null;
  rewardsExpireAt: string | null;
}

export interface QuestUserStatus {
  enrolledAt: string | null;
  completedAt: string | null;
  claimedAt: string | null;
  progress: Record<string, number>;
  streamProgressSeconds: number | null;
}

export interface NormalizedQuest {
  id: string;
  config: QuestConfig;
  userStatus: QuestUserStatus;
  trafficMetadataSealed: string | null;
}

export interface QuestAccessState {
  isSuspended: boolean;
  suspendedUntil: string | null;
  enrollmentBlockedUntil: string | null;
  excludedQuestIds: string[];
}
